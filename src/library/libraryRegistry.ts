import * as TreeSitter from 'web-tree-sitter';
import {
  clonePorts,
  getDefaultLibraryPorts,
  isPortKind,
} from '../graph/operationSpecs';
import { parsePythonSource } from '../parser/treeSitter';
import {
  Block,
  BlockCategory,
  BlockGenerationKind,
  BlockModel,
  BlockParam,
  BlockParamValueType,
  LibraryModuleSpec,
  LibraryParamSpec,
  LibraryRegistry,
  ParseDiagnostic,
  PortCardinality,
  PortSpec,
  SourceRange,
} from '../parser/types';

const CATEGORY_VALUES = new Set<BlockCategory>([
  'attention',
  'feedforward',
  'normalization',
  'embedding',
  'head',
  'container',
  'custom',
]);

const GENERATION_KIND_VALUES = new Set<BlockGenerationKind>([
  'single',
  'repeatable',
]);

const CARDINALITY_VALUES = new Set<PortCardinality>(['one', 'many']);

type PythonLiteral =
  | string
  | number
  | boolean
  | null
  | PythonLiteral[]
  | { [key: string]: PythonLiteral };

export async function loadLibraryRegistryFromFile(
  filePath: string
): Promise<LibraryRegistry> {
  const fs = await import('node:fs/promises');
  const sourceCode = await fs.readFile(filePath, 'utf8');
  return parseLibraryRegistry(sourceCode, filePath);
}

export async function parseLibraryRegistry(
  sourceCode: string,
  filePath: string
): Promise<LibraryRegistry> {
  const tree = await parsePythonSource(sourceCode);
  const diagnostics: ParseDiagnostic[] = [];
  const diagnosticKeys = new Set<string>();
  const assignment = findRegistryAssignment(tree.rootNode);

  if (!assignment) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'missing-block-library',
      'error',
      'Could not find a top-level BLOCK_LIBRARY assignment.',
      {
        startLine: 1,
        endLine: 1,
        startCol: 0,
        endCol: 1,
      }
    );

    return {
      sourceFile: filePath,
      importPath: '',
      modules: [],
      diagnostics,
    };
  }

  const registryLiteral = parseLiteralNode(
    assignment,
    diagnostics,
    diagnosticKeys
  );
  const registryObject =
    registryLiteral && !Array.isArray(registryLiteral) && typeof registryLiteral === 'object'
      ? registryLiteral
      : undefined;

  if (!registryObject) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-block-library',
      'error',
      'BLOCK_LIBRARY must be a dictionary literal.',
      toSourceRange(assignment)
    );

    return {
      sourceFile: filePath,
      importPath: '',
      modules: [],
      diagnostics,
    };
  }

  const importPath = normalizeStringField(
    registryObject.import_path,
    'import_path',
    assignment,
    diagnostics,
    diagnosticKeys
  );
  const modulesValue = registryObject.modules;
  const moduleObjects = Array.isArray(modulesValue) ? modulesValue : [];

  if (!Array.isArray(modulesValue)) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-library-modules',
      'error',
      'BLOCK_LIBRARY.modules must be a list of module definitions.',
      toSourceRange(assignment)
    );
  }

  const modules: LibraryModuleSpec[] = [];
  const seenKeys = new Set<string>();

  moduleObjects.forEach((entry, index) => {
    if (!entry || Array.isArray(entry) || typeof entry !== 'object') {
      pushDiagnostic(
        diagnostics,
        diagnosticKeys,
        'invalid-library-module',
        'error',
        `Module entry ${index + 1} must be a dictionary literal.`,
        toSourceRange(assignment)
      );
      return;
    }

    const moduleSpec = parseModuleSpec(
      entry as Record<string, PythonLiteral>,
      index,
      assignment,
      diagnostics,
      diagnosticKeys
    );
    if (!moduleSpec) {
      return;
    }

    if (seenKeys.has(moduleSpec.key)) {
      pushDiagnostic(
        diagnostics,
        diagnosticKeys,
        'duplicate-library-key',
        'error',
        `Module key "${moduleSpec.key}" is duplicated in BLOCK_LIBRARY.modules.`,
        toSourceRange(assignment)
      );
      return;
    }

    seenKeys.add(moduleSpec.key);
    modules.push(moduleSpec);
  });

  if (importPath && !isValidImportPath(importPath)) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-import-path',
      'error',
      'BLOCK_LIBRARY.import_path must be a valid dotted Python import path.',
      toSourceRange(assignment)
    );
  }

  return {
    sourceFile: filePath,
    importPath,
    modules,
    diagnostics,
  };
}

export function bindBlocksToLibrary(
  model: BlockModel,
  registry?: LibraryRegistry,
  blockParamOverrides: Record<string, Record<string, string>> = {}
): BlockModel {
  const modulesByKey = new Map(
    (registry?.modules ?? []).map((module) => [module.key, module])
  );
  const modulesByClassName = new Map(
    (registry?.modules ?? []).map((module) => [module.className, module])
  );
  const modulesByLabel = new Map(
    (registry?.modules ?? []).map((module) => [module.label, module])
  );
  const instanceNames = new Map<string, number>();

  const blocks = model.blocks.map((block) => {
    const paramOverrides = blockParamOverrides[block.id] ?? {};

    if (block.nodeKind === 'operation') {
      const params = applyParamOverrides(
        block.canvasParams ?? block.params,
        paramOverrides
      );
      return {
        ...block,
        origin: (block.origin === 'canvas' ? 'canvas' : block.origin) as Block['origin'],
        instanceName: createStableInstanceName(
          block.instanceName || block.label,
          instanceNames
        ),
        generatable: true,
        ports: clonePorts(block.ports),
        params,
        canvasParams: cloneParams(params),
      };
    }

    const matchedModule = findMatchingModuleSpec(
      block,
      modulesByKey,
      modulesByClassName,
      modulesByLabel
    );
    const params = matchedModule
      ? mergeLibraryParams(
          matchedModule,
          block.canvasParams ?? block.params,
          paramOverrides
        )
      : applyParamOverrides(block.canvasParams ?? block.params, paramOverrides);
    const nextLabel = block.label || matchedModule?.label || block.className;
    const nextInstanceName = createStableInstanceName(
      block.instanceName || nextLabel || block.className,
      instanceNames
    );

    return {
      ...block,
      origin: (
        block.origin === 'canvas'
          ? 'canvas'
          : matchedModule
            ? 'library-bound'
            : 'code'
      ) as Block['origin'],
      nodeKind: 'library' as const,
      label: nextLabel,
      className: matchedModule?.className ?? block.className,
      category: matchedModule?.category ?? block.category,
      libraryKey: matchedModule?.key ?? block.libraryKey,
      instanceName: nextInstanceName,
      generatable: Boolean(matchedModule),
      generationKind: matchedModule?.generationKind ?? 'single',
      ports: clonePorts(matchedModule ? toModulePorts(matchedModule) : block.ports),
      params,
      canvasParams: cloneParams(params),
    };
  });

  return {
    ...model,
    blocks,
  };
}

function parseModuleSpec(
  moduleObject: Record<string, PythonLiteral>,
  index: number,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): LibraryModuleSpec | undefined {
  const key = normalizeStringField(
    moduleObject.key,
    `modules[${index}].key`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const label = normalizeStringField(
    moduleObject.label,
    `modules[${index}].label`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const className = normalizeStringField(
    moduleObject.class_name,
    `modules[${index}].class_name`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const category = normalizeCategory(
    moduleObject.category,
    `modules[${index}].category`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const generationKind = normalizeGenerationKind(
    moduleObject.generation_kind,
    `modules[${index}].generation_kind`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const paramsValue = moduleObject.params;

  if (!Array.isArray(paramsValue)) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-library-params',
      'error',
      `modules[${index}].params must be a list of parameter definitions.`,
      toSourceRange(fallbackNode)
    );
    return undefined;
  }

  const params = paramsValue
    .map((entry, paramIndex) => {
      if (!entry || Array.isArray(entry) || typeof entry !== 'object') {
        pushDiagnostic(
          diagnostics,
          diagnosticKeys,
          'invalid-library-param-entry',
          'error',
          `modules[${index}].params[${paramIndex}] must be a dictionary literal.`,
          toSourceRange(fallbackNode)
        );
        return undefined;
      }

      return parseParamSpec(
        entry as Record<string, PythonLiteral>,
        index,
        paramIndex,
        fallbackNode,
        diagnostics,
        diagnosticKeys
      );
    })
    .filter((entry): entry is LibraryParamSpec => Boolean(entry));

  const inputs = parseInputPorts(
    moduleObject.inputs,
    index,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const output = parseOutputPort(
    moduleObject.output,
    index,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );

  if (!key || !label || !className || !category || !generationKind) {
    return undefined;
  }

  return {
    key,
    label,
    className,
    category,
    generationKind,
    inputs,
    output,
    params,
  };
}

function parseParamSpec(
  paramObject: Record<string, PythonLiteral>,
  moduleIndex: number,
  paramIndex: number,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): LibraryParamSpec | undefined {
  const fieldPrefix = `modules[${moduleIndex}].params[${paramIndex}]`;
  const name = normalizeStringField(
    paramObject.name,
    `${fieldPrefix}.name`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const type = normalizeStringField(
    paramObject.type,
    `${fieldPrefix}.type`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );

  if (!name || !type) {
    return undefined;
  }

  const defaultLiteral = paramObject.default;
  const requiredFlag =
    typeof paramObject.required === 'boolean'
      ? paramObject.required
      : typeof defaultLiteral === 'undefined';

  if (
    typeof defaultLiteral !== 'undefined' &&
    (Array.isArray(defaultLiteral) ||
      (defaultLiteral !== null && typeof defaultLiteral === 'object'))
  ) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-library-param-default',
      'error',
      `${fieldPrefix}.default must be a scalar literal value.`,
      toSourceRange(fallbackNode)
    );
    return undefined;
  }

  return {
    name,
    type,
    defaultValue:
      typeof defaultLiteral === 'undefined'
        ? undefined
        : pythonLiteralToSource(defaultLiteral),
    required: requiredFlag,
    valueType:
      typeof defaultLiteral === 'undefined'
        ? inferValueTypeFromTypeName(type)
        : classifyLiteralValue(defaultLiteral),
  };
}

function parseInputPorts(
  value: PythonLiteral | undefined,
  moduleIndex: number,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): PortSpec[] {
  if (typeof value === 'undefined') {
    return getDefaultLibraryPorts().inputs;
  }

  if (!Array.isArray(value)) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-library-inputs',
      'error',
      `modules[${moduleIndex}].inputs must be a list of port definitions.`,
      toSourceRange(fallbackNode)
    );
    return getDefaultLibraryPorts().inputs;
  }

  const seenNames = new Set<string>();
  const ports = value
    .map((entry, portIndex) => {
      if (!entry || Array.isArray(entry) || typeof entry !== 'object') {
        pushDiagnostic(
          diagnostics,
          diagnosticKeys,
          'invalid-library-input-port',
          'error',
          `modules[${moduleIndex}].inputs[${portIndex}] must be a dictionary literal.`,
          toSourceRange(fallbackNode)
        );
        return undefined;
      }

      const port = parsePortSpec(
        entry as Record<string, PythonLiteral>,
        `modules[${moduleIndex}].inputs[${portIndex}]`,
        fallbackNode,
        diagnostics,
        diagnosticKeys,
        'one'
      );
      if (!port) {
        return undefined;
      }
      if (seenNames.has(port.name)) {
        pushDiagnostic(
          diagnostics,
          diagnosticKeys,
          'duplicate-library-port',
          'error',
          `modules[${moduleIndex}] declares duplicate input port "${port.name}".`,
          toSourceRange(fallbackNode)
        );
        return undefined;
      }
      seenNames.add(port.name);
      return port;
    })
    .filter((entry): entry is PortSpec => Boolean(entry));

  return ports.length > 0 ? ports : getDefaultLibraryPorts().inputs;
}

function parseOutputPort(
  value: PythonLiteral | undefined,
  moduleIndex: number,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): PortSpec {
  if (typeof value === 'undefined') {
    return getDefaultLibraryPorts().output;
  }

  if (!value || Array.isArray(value) || typeof value !== 'object') {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-library-output',
      'error',
      `modules[${moduleIndex}].output must be a dictionary literal.`,
      toSourceRange(fallbackNode)
    );
    return getDefaultLibraryPorts().output;
  }

  return (
    parsePortSpec(
      value as Record<string, PythonLiteral>,
      `modules[${moduleIndex}].output`,
      fallbackNode,
      diagnostics,
      diagnosticKeys,
      'one'
    ) ?? getDefaultLibraryPorts().output
  );
}

function parsePortSpec(
  portObject: Record<string, PythonLiteral>,
  fieldPrefix: string,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>,
  defaultCardinality: PortCardinality
): PortSpec | undefined {
  const name = normalizeStringField(
    portObject.name,
    `${fieldPrefix}.name`,
    fallbackNode,
    diagnostics,
    diagnosticKeys
  );
  const kindValue = portObject.kind;
  const cardinalityValue = portObject.cardinality;

  if (!name) {
    return undefined;
  }

  if (typeof kindValue !== 'string' || !isPortKind(kindValue)) {
    pushDiagnostic(
      diagnostics,
      diagnosticKeys,
      'invalid-library-port-kind',
      'error',
      `${fieldPrefix}.kind must be "tensor" or "mask".`,
      toSourceRange(fallbackNode)
    );
    return undefined;
  }

  let cardinality = defaultCardinality;
  if (typeof cardinalityValue !== 'undefined') {
    if (
      typeof cardinalityValue !== 'string' ||
      !CARDINALITY_VALUES.has(cardinalityValue as PortCardinality)
    ) {
      pushDiagnostic(
        diagnostics,
        diagnosticKeys,
        'invalid-library-port-cardinality',
        'error',
        `${fieldPrefix}.cardinality must be "one" or "many".`,
        toSourceRange(fallbackNode)
      );
      return undefined;
    }
    cardinality = cardinalityValue as PortCardinality;
  }

  return {
    name,
    kind: kindValue,
    required:
      typeof portObject.required === 'boolean' ? portObject.required : true,
    cardinality,
  };
}

function mergeLibraryParams(
  moduleSpec: LibraryModuleSpec,
  existingParams: BlockParam[],
  overrides: Record<string, string>
): BlockParam[] {
  const existingByName = new Map(
    existingParams.map((param) => [param.name, param])
  );
  const params = moduleSpec.params.map((param) => {
    const existing = existingByName.get(param.name);
    const currentValue =
      overrides[param.name] ??
      existing?.currentValue ??
      existing?.defaultValue ??
      param.defaultValue ??
      '';

    return {
      name: param.name,
      type: param.type,
      defaultValue: param.defaultValue,
      currentValue,
      required: param.required,
      editable: existing?.editable ?? param.valueType !== 'expression',
      valueType: param.valueType,
      sourceRange: existing?.sourceRange,
      valueRange: existing?.valueRange,
    };
  });

  if (
    moduleSpec.generationKind === 'repeatable' &&
    !params.some((param) => param.name === 'repeat_count')
  ) {
    params.unshift({
      name: 'repeat_count',
      type: 'int',
      defaultValue: '2',
      currentValue: overrides.repeat_count ?? '2',
      required: true,
      editable: true,
      valueType: 'number',
      sourceRange: undefined,
      valueRange: undefined,
    });
  }

  return params;
}

function applyParamOverrides(
  params: BlockParam[],
  overrides: Record<string, string>
): BlockParam[] {
  return cloneParams(params).map((param) =>
    Object.prototype.hasOwnProperty.call(overrides, param.name)
      ? {
          ...param,
          currentValue: overrides[param.name],
        }
      : param
  );
}

function toModulePorts(moduleSpec: LibraryModuleSpec) {
  return {
    inputs: moduleSpec.inputs.map((port) => ({ ...port })),
    output: { ...moduleSpec.output },
  };
}

function findMatchingModuleSpec(
  block: Block,
  modulesByKey: Map<string, LibraryModuleSpec>,
  modulesByClassName: Map<string, LibraryModuleSpec>,
  modulesByLabel: Map<string, LibraryModuleSpec>
): LibraryModuleSpec | undefined {
  if (block.libraryKey && modulesByKey.has(block.libraryKey)) {
    return modulesByKey.get(block.libraryKey);
  }

  return (
    modulesByClassName.get(block.className) ??
    modulesByKey.get(block.className) ??
    modulesByLabel.get(block.label) ??
    modulesByClassName.get(block.label)
  );
}

function createStableInstanceName(
  seed: string,
  instanceNames: Map<string, number>
): string {
  const baseName = slugify(seed) || 'block';
  const count = (instanceNames.get(baseName) ?? 0) + 1;
  instanceNames.set(baseName, count);
  return count === 1 ? baseName : `${baseName}_${count}`;
}

function findRegistryAssignment(root: TreeSitter.Node): TreeSitter.Node | undefined {
  for (const child of namedChildren(root)) {
    const assignment = unwrapAssignment(child);
    if (!assignment) {
      continue;
    }

    const leftNode =
      assignment.childForFieldName('left') ??
      namedChildren(assignment)[0];
    const rightNode =
      assignment.childForFieldName('right') ??
      namedChildren(assignment).at(-1);

    if (leftNode?.text.trim() === 'BLOCK_LIBRARY' && rightNode) {
      return rightNode;
    }
  }

  return undefined;
}

function unwrapAssignment(node: TreeSitter.Node): TreeSitter.Node | undefined {
  if (node.type === 'assignment') {
    return node;
  }

  if (node.type === 'expression_statement') {
    return namedChildren(node).find((child) => child.type === 'assignment');
  }

  return undefined;
}

function parseLiteralNode(
  node: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): PythonLiteral | undefined {
  if (node.type === 'parenthesized_expression') {
    const inner = namedChildren(node)[0];
    return inner ? parseLiteralNode(inner, diagnostics, diagnosticKeys) : undefined;
  }

  if (node.type === 'string') {
    return decodePythonString(node.text);
  }

  const trimmedText = node.text.trim();
  const lowered = trimmedText.toLowerCase();
  if (lowered === 'true') {
    return true;
  }
  if (lowered === 'false') {
    return false;
  }
  if (lowered === 'none' || lowered === 'null') {
    return null;
  }
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(trimmedText)) {
    return Number(trimmedText);
  }

  if (node.type === 'list' || node.type === 'tuple') {
    return namedChildren(node)
      .filter((child) => child.type !== ',')
      .map((child) => parseLiteralNode(child, diagnostics, diagnosticKeys))
      .filter((child): child is PythonLiteral => typeof child !== 'undefined');
  }

  if (node.type === 'dictionary') {
    const result: Record<string, PythonLiteral> = {};

    for (const pairNode of namedChildren(node).filter(
      (child) => child.type === 'pair'
    )) {
      const keyNode =
        pairNode.childForFieldName('key') ?? namedChildren(pairNode)[0];
      const valueNode =
        pairNode.childForFieldName('value') ?? namedChildren(pairNode).at(-1);
      const keyValue =
        keyNode && parseLiteralNode(keyNode, diagnostics, diagnosticKeys);
      const value =
        valueNode && parseLiteralNode(valueNode, diagnostics, diagnosticKeys);

      if (typeof keyValue !== 'string' || typeof value === 'undefined') {
        pushDiagnostic(
          diagnostics,
          diagnosticKeys,
          'unsupported-library-dict-entry',
          'error',
          'Dictionary keys and values in BLOCK_LIBRARY must be literal values.',
          toSourceRange(pairNode)
        );
        continue;
      }

      result[keyValue] = value;
    }

    return result;
  }

  pushDiagnostic(
    diagnostics,
    diagnosticKeys,
    'unsupported-library-literal',
    'error',
    `Unsupported literal expression "${trimmedText}" in BLOCK_LIBRARY.`,
    toSourceRange(node)
  );
  return undefined;
}

function normalizeStringField(
  value: PythonLiteral | undefined,
  fieldName: string,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): string {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }

  pushDiagnostic(
    diagnostics,
    diagnosticKeys,
    'missing-library-string-field',
    'error',
    `${fieldName} must be a non-empty string literal.`,
    toSourceRange(fallbackNode)
  );
  return '';
}

function normalizeCategory(
  value: PythonLiteral | undefined,
  fieldName: string,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): BlockCategory | undefined {
  if (typeof value === 'string' && CATEGORY_VALUES.has(value as BlockCategory)) {
    return value as BlockCategory;
  }

  pushDiagnostic(
    diagnostics,
    diagnosticKeys,
    'invalid-library-category',
    'error',
    `${fieldName} must be one of ${Array.from(CATEGORY_VALUES).join(', ')}.`,
    toSourceRange(fallbackNode)
  );
  return undefined;
}

function normalizeGenerationKind(
  value: PythonLiteral | undefined,
  fieldName: string,
  fallbackNode: TreeSitter.Node,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): BlockGenerationKind | undefined {
  if (
    typeof value === 'string' &&
    GENERATION_KIND_VALUES.has(value as BlockGenerationKind)
  ) {
    return value as BlockGenerationKind;
  }

  pushDiagnostic(
    diagnostics,
    diagnosticKeys,
    'invalid-library-generation-kind',
    'error',
    `${fieldName} must be "single" or "repeatable".`,
    toSourceRange(fallbackNode)
  );
  return undefined;
}

function inferValueTypeFromTypeName(typeName: string): BlockParamValueType {
  const normalized = typeName.trim().toLowerCase();
  if (
    normalized === 'int' ||
    normalized === 'float' ||
    normalized === 'number'
  ) {
    return 'number';
  }
  if (normalized === 'str' || normalized === 'string') {
    return 'string';
  }
  if (normalized === 'bool' || normalized === 'boolean') {
    return 'boolean';
  }
  if (normalized === 'none' || normalized === 'null') {
    return 'none';
  }
  return 'expression';
}

function classifyLiteralValue(value: PythonLiteral): BlockParamValueType {
  if (typeof value === 'number') {
    return 'number';
  }
  if (typeof value === 'string') {
    return 'string';
  }
  if (typeof value === 'boolean') {
    return 'boolean';
  }
  if (value === null) {
    return 'none';
  }
  return 'expression';
}

function pythonLiteralToSource(value: string | number | boolean | null): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'True' : 'False';
  }
  if (value === null) {
    return 'None';
  }
  return String(value);
}

function decodePythonString(text: string): string {
  const prefixMatch = text.match(/^([rRuUbBfF]{0,2})/);
  const prefix = prefixMatch?.[0] ?? '';
  const raw = prefix.toLowerCase().includes('r');
  const withoutPrefix = text.slice(prefix.length);

  for (const quote of ['"""', "'''", '"', '\'']) {
    if (
      withoutPrefix.startsWith(quote) &&
      withoutPrefix.endsWith(quote)
    ) {
      const inner = withoutPrefix.slice(quote.length, -quote.length);
      return raw ? inner : unescapePythonString(inner, quote);
    }
  }

  return withoutPrefix;
}

function unescapePythonString(value: string, quote: string): string {
  return value
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\\/g, '\\')
    .replace(quote === '"' ? /\\"/g : /\\'/g, quote === '"' ? '"' : '\'');
}

function isValidImportPath(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value);
}

function cloneParams(params: BlockParam[]): BlockParam[] {
  return params.map((param) => ({ ...param }));
}

function namedChildren(node: TreeSitter.Node | null | undefined): TreeSitter.Node[] {
  return (node?.namedChildren ?? []).filter(
    (child): child is TreeSitter.Node => Boolean(child)
  );
}

function toSourceRange(node: TreeSitter.Node): SourceRange {
  return {
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    startCol: node.startPosition.column,
    endCol: node.endPosition.column,
  };
}

function pushDiagnostic(
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>,
  code: string,
  severity: ParseDiagnostic['severity'],
  message: string,
  range: SourceRange
): void {
  const key = `${code}:${message}:${range.startLine}:${range.startCol}:${range.endLine}:${range.endCol}`;
  if (diagnosticKeys.has(key)) {
    return;
  }

  diagnosticKeys.add(key);
  diagnostics.push({
    code,
    severity,
    message,
    range,
  });
}

function slugify(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}
