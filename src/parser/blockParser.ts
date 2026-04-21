import * as TreeSitter from 'web-tree-sitter';
import { getDefaultLibraryPorts } from '../graph/operationSpecs';
import { parsePythonSource } from './treeSitter';
import {
  Block,
  BlockCategory,
  BlockConnection,
  BlockModel,
  BlockParam,
  BlockParamValueType,
  ForwardEdge,
  ParseDiagnostic,
  SourceRange,
  SubModule,
  SubModuleKind,
} from './types';

const DIRECT_MODULE_BASES = new Set([
  'nn.Module',
  'torch.nn.Module',
  'nn.Sequential',
  'nn.ModuleList',
  'PreTrainedModel',
  'PretrainedModel',
]);

interface ClassInfo {
  id: string;
  className: string;
  node: TreeSitter.Node;
  body: TreeSitter.Node | null;
  baseNames: string[];
}

interface ParseContext {
  diagnostics: ParseDiagnostic[];
  diagnosticKeys: Set<string>;
  classInfos: ClassInfo[];
  moduleClassNames: Set<string>;
}

type StatementHandlerContext = {
  provenance: Map<string, string>;
  iteratorBindings: Map<string, string>;
  residualCounter: number;
};

export async function parseBlocks(
  sourceCode: string,
  filePath: string
): Promise<BlockModel> {
  const tree = await parsePythonSource(sourceCode);
  const root = tree.rootNode;
  const context: ParseContext = {
    diagnostics: [],
    diagnosticKeys: new Set<string>(),
    classInfos: collectClassInfos(root),
    moduleClassNames: new Set<string>(),
  };

  context.moduleClassNames = resolveModuleClassNames(context.classInfos);

  const blocks = context.classInfos
    .filter((info) => context.moduleClassNames.has(info.className))
    .map((info) => parseModuleClass(info, context));

  resolveSubModuleTargets(blocks);

  return {
    version: '1.0',
    sourceFile: filePath,
    blocks,
    connections: inferConnections(blocks),
    diagnostics: context.diagnostics.sort(compareDiagnostics),
  };
}

function collectClassInfos(root: TreeSitter.Node): ClassInfo[] {
  return namedChildren(root)
    .filter((node) => node.type === 'class_definition')
    .map((node) => {
      const className = node.childForFieldName('name')?.text ?? 'anonymous';
      const body = node.childForFieldName('body');
      const baseNames = namedChildren(node.childForFieldName('superclasses'))
        .map((child) => child.text.trim())
        .filter(Boolean);

      return {
        id: slugify(className),
        className,
        node,
        body,
        baseNames,
      };
    });
}

function resolveModuleClassNames(classInfos: ClassInfo[]): Set<string> {
  const discovered = new Set<string>();

  for (const info of classInfos) {
    if (info.baseNames.some((baseName) => DIRECT_MODULE_BASES.has(baseName))) {
      discovered.add(info.className);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const info of classInfos) {
      if (discovered.has(info.className)) {
        continue;
      }

      if (info.baseNames.some((baseName) => discovered.has(baseName))) {
        discovered.add(info.className);
        changed = true;
      }
    }
  }

  return discovered;
}

function parseModuleClass(info: ClassInfo, context: ParseContext): Block {
  const initFn = findFunction(info, '__init__');
  const forwardFn = findFunction(info, 'forward');

  const params = initFn
    ? extractInitParams(initFn, info.id, context.diagnostics, context.diagnosticKeys)
    : [];
  const subModules = initFn
    ? extractSubModules(initFn, info.id, context)
    : [];
  const forwardFlow = forwardFn
    ? extractForwardFlow(forwardFn, info.id, context)
    : [];

  return {
    id: info.id,
    label: info.className,
    className: info.className,
    category: inferCategory(info.className, subModules),
    origin: 'code',
    nodeKind: 'library',
    instanceName: slugify(info.className),
    generatable: false,
    generationKind: 'single',
    ports: getDefaultLibraryPorts(),
    sourceRange: toSourceRange(info.node),
    params,
    canvasParams: undefined,
    subModules,
    forwardFlow,
  };
}

function findFunction(info: ClassInfo, functionName: string): TreeSitter.Node | null {
  if (!info.body) {
    return null;
  }

  return (
    namedChildren(info.body).find(
      (node) =>
        node.type === 'function_definition' &&
        node.childForFieldName('name')?.text === functionName
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// __init__ parameter extraction
// ---------------------------------------------------------------------------

/**
 * Extract constructor parameters from `def __init__(self, ...)`.
 */
function extractInitParams(
  initFn: TreeSitter.Node,
  blockId: string,
  diagnostics: ParseDiagnostic[],
  diagnosticKeys: Set<string>
): BlockParam[] {
  const parametersNode = initFn.childForFieldName('parameters');
  if (!parametersNode) {
    return [];
  }

  return namedChildren(parametersNode)
    .filter((node) => !isSelfParameter(node))
    .flatMap((node) => {
      if (isSplatParameter(node)) {
        return [];
      }

      const nameNode = node.childForFieldName('name') ?? firstIdentifier(node);
      if (!nameNode) {
        pushDiagnostic(
          diagnostics,
          diagnosticKeys,
          'unsupported-parameter-shape',
          'warning',
          'Encountered an unsupported constructor parameter shape.',
          toSourceRange(node),
          blockId
        );
        return [];
      }

      const valueNode = node.childForFieldName('value');
      const { valueType, editable } = classifyParameterValue(valueNode);

      return [
        {
          name: nameNode.text,
          type: node.childForFieldName('type')?.text,
          defaultValue: valueNode?.text,
          currentValue: valueNode?.text,
          editable,
          valueType,
          sourceRange: toSourceRange(node),
          valueRange: valueNode ? toSourceRange(valueNode) : undefined,
        },
      ];
    });
}

// ---------------------------------------------------------------------------
// Sub-module extraction
// ---------------------------------------------------------------------------

/**
 * Extract sub-module assignments from __init__ body.
 * Looks for patterns like `self.attention = nn.MultiheadAttention(...)`.
 */
function extractSubModules(
  initFn: TreeSitter.Node,
  blockId: string,
  context: ParseContext
): SubModule[] {
  const body = initFn.childForFieldName('body');
  if (!body) {
    return [];
  }

  const subModules: SubModule[] = [];

  for (const statement of namedChildren(body)) {
    if (isUnsupportedControlFlow(statement)) {
      pushDiagnostic(
        context.diagnostics,
        context.diagnosticKeys,
        'unsupported-init-control-flow',
        'warning',
        'Control flow inside __init__ is only partially supported.',
        toSourceRange(statement),
        blockId
      );
      continue;
    }

    const expression = unwrapExpressionStatement(statement);
    if (!expression) {
      continue;
    }

    if (expression.type === 'assignment') {
      const left = expression.childForFieldName('left');
      const right = expression.childForFieldName('right');
      const attributeName = getSelfAttributeName(left);

      if (!attributeName || !right) {
        continue;
      }

      if (right.type === 'call') {
        const subModule = toSubModule(
          attributeName,
          right,
          expression,
          blockId,
          context
        );
        if (subModule) {
          subModules.push(subModule);
        }
        continue;
      }

      if (right.type === 'list' || right.type === 'list_comprehension') {
        pushDiagnostic(
          context.diagnostics,
          context.diagnosticKeys,
          'unsupported-dynamic-submodule-container',
          'warning',
          `Dynamic list construction for self.${attributeName} is not supported. Wrap repeated layers in nn.ModuleList.`,
          toSourceRange(right),
          blockId
        );
      }

      continue;
    }

    if (expression.type === 'call') {
      const callee = expression.childForFieldName('function');
      if (callee?.type === 'attribute' && callee.text.startsWith('self.')) {
        const text = callee.text;
        if (text.endsWith('.append') || text.endsWith('.extend')) {
          pushDiagnostic(
            context.diagnostics,
            context.diagnosticKeys,
            'unsupported-dynamic-submodule-container',
            'warning',
            `Mutating ${text.replace(/^self\./, '')} at runtime is not supported in the MVP parser.`,
            toSourceRange(expression),
            blockId
          );
        }
      }
    }
  }

  return subModules;
}

function toSubModule(
  attributeName: string,
  callNode: TreeSitter.Node,
  assignmentNode: TreeSitter.Node,
  blockId: string,
  context: ParseContext
): SubModule | null {
  const callee = callNode.childForFieldName('function');
  const calleeText = callee?.text;

  if (!callee || !calleeText) {
    pushDiagnostic(
      context.diagnostics,
      context.diagnosticKeys,
      'unsupported-dynamic-call',
      'warning',
      `Could not resolve the constructor call for self.${attributeName}.`,
      toSourceRange(callNode),
      blockId
    );
    return null;
  }

  const argumentsNode = callNode.childForFieldName('arguments');
  const args = argumentsNode
    ? namedChildren(argumentsNode).map(
        (node) => extractArgumentValue(node)?.text ?? node.text
      )
    : [];

  let kind: SubModuleKind = 'custom';
  let moduleType = calleeText;
  let repeatExpr: string | undefined;

  if (calleeText === 'nn.ModuleList' || calleeText === 'torch.nn.ModuleList') {
    kind = 'module-list';
    const moduleListInfo = analyzeModuleList(callNode);
    moduleType = moduleListInfo.moduleType;
    repeatExpr = moduleListInfo.repeatExpr;
  } else if (
    calleeText === 'nn.Sequential' ||
    calleeText === 'torch.nn.Sequential'
  ) {
    kind = 'sequential';
  } else if (
    calleeText.startsWith('nn.') ||
    calleeText.startsWith('torch.nn.')
  ) {
    kind = 'builtin';
  }

  return {
    name: attributeName,
    moduleType,
    kind,
    args,
    repeatExpr,
    sourceRange: toSourceRange(assignmentNode),
  };
}

function analyzeModuleList(callNode: TreeSitter.Node): {
  moduleType: string;
  repeatExpr?: string;
} {
  const argumentsNode = callNode.childForFieldName('arguments');
  if (!argumentsNode) {
    return { moduleType: 'nn.ModuleList' };
  }

  const [firstArg] = namedChildren(argumentsNode);
  if (!firstArg) {
    return { moduleType: 'nn.ModuleList' };
  }

  if (firstArg.type === 'list_comprehension') {
    const bodyNode = firstArg.childForFieldName('body');
    const clause = namedChildren(firstArg).find(
      (node) => node.type === 'for_in_clause'
    );
    const repeatTarget = clause?.childForFieldName('right');

    return {
      moduleType:
        bodyNode?.type === 'call'
          ? bodyNode.childForFieldName('function')?.text ?? 'nn.ModuleList'
          : 'nn.ModuleList',
      repeatExpr: simplifyRepeatExpression(repeatTarget),
    };
  }

  if (firstArg.type === 'list' || firstArg.type === 'tuple') {
    const callChildren = namedChildren(firstArg).filter(
      (node) => node.type === 'call'
    );
    if (callChildren.length > 0) {
      return {
        moduleType:
          callChildren[0].childForFieldName('function')?.text ?? 'nn.ModuleList',
      };
    }
  }

  return { moduleType: 'nn.ModuleList' };
}

function simplifyRepeatExpression(
  node: TreeSitter.Node | null | undefined
): string | undefined {
  if (!node) {
    return undefined;
  }

  if (
    node.type === 'call' &&
    node.childForFieldName('function')?.text === 'range'
  ) {
    const args = node.childForFieldName('arguments');
    const values = args ? namedChildren(args).map((child) => child.text) : [];
    if (values.length === 1) {
      return values[0];
    }
    if (values.length > 1) {
      return `range(${values.join(', ')})`;
    }
  }

  return node.text;
}

// ---------------------------------------------------------------------------
// Forward flow extraction
// ---------------------------------------------------------------------------

/**
 * Extract data-flow from forward() method.
 * MVP: identify `self.xxx(...)` calls and variable assignments.
 */
function extractForwardFlow(
  forwardFn: TreeSitter.Node,
  blockId: string,
  context: ParseContext
): ForwardEdge[] {
  const body = forwardFn.childForFieldName('body');
  const parameters = forwardFn.childForFieldName('parameters');
  if (!body || !parameters) {
    return [];
  }

  const state: StatementHandlerContext = {
    provenance: buildInitialProvenance(parameters),
    iteratorBindings: new Map<string, string>(),
    residualCounter: 0,
  };
  const edges: ForwardEdge[] = [];
  const seenEdgeKeys = new Set<string>();

  for (const statement of namedChildren(body)) {
    handleForwardStatement(
      statement,
      edges,
      seenEdgeKeys,
      state,
      blockId,
      context
    );
  }

  return edges;
}

function handleForwardStatement(
  statement: TreeSitter.Node,
  edges: ForwardEdge[],
  seenEdgeKeys: Set<string>,
  state: StatementHandlerContext,
  blockId: string,
  context: ParseContext
): void {
  if (isUnsupportedControlFlow(statement)) {
    pushDiagnostic(
      context.diagnostics,
      context.diagnosticKeys,
      'unsupported-forward-control-flow',
      'warning',
      'Conditional or exception-based control flow in forward() is not visualized by the MVP parser.',
      toSourceRange(statement),
      blockId
    );
    return;
  }

  if (statement.type === 'for_statement') {
    const iteratorName = statement.childForFieldName('left')?.text;
    const iterable = statement.childForFieldName('right');
    const body = statement.childForFieldName('body');
    const iterableName = getSelfAttributeName(iterable);
    const moduleLabel = iterableName ? `${iterableName}[*]` : undefined;

    if (!iteratorName || !moduleLabel || !body) {
      pushDiagnostic(
        context.diagnostics,
        context.diagnosticKeys,
        'unsupported-forward-loop',
        'warning',
        'Only loops over self.<module_list> are supported in forward().',
        toSourceRange(statement),
        blockId
      );
      return;
    }

    state.iteratorBindings.set(iteratorName, moduleLabel);
    for (const child of namedChildren(body)) {
      handleForwardStatement(
        child,
        edges,
        seenEdgeKeys,
        state,
        blockId,
        context
      );
    }
    state.iteratorBindings.delete(iteratorName);
    return;
  }

  const expression = unwrapExpressionStatement(statement);
  if (!expression) {
    return;
  }

  if (expression.type !== 'assignment') {
    if (
      expression.type === 'call' &&
      expression.childForFieldName('function')?.type === 'call' &&
      expression.childForFieldName('function')?.text.startsWith('getattr(')
    ) {
      pushDiagnostic(
        context.diagnostics,
        context.diagnosticKeys,
        'unsupported-dynamic-call',
        'warning',
        'Dynamic getattr(...) calls are not visualized by the MVP parser.',
        toSourceRange(expression),
        blockId
      );
    }
    return;
  }

  const left = expression.childForFieldName('left');
  const right = expression.childForFieldName('right');
  const targetName = resolveAssignmentTargetName(left);
  if (!right || !targetName) {
    return;
  }

  if (right.type === 'call') {
    const source = resolveCallSource(
      right,
      edges,
      seenEdgeKeys,
      state,
      blockId,
      context
    );
    if (source) {
      state.provenance.set(targetName, source);
    }
    return;
  }

  if (right.type === 'binary_operator' && right.text.includes('+')) {
    const leftNode = right.childForFieldName('left');
    const rightNode = right.childForFieldName('right');
    const mergeSources: string[] = [];

    const leftSource = resolveValueSource(
      leftNode,
      edges,
      seenEdgeKeys,
      state,
      blockId,
      context
    );
    const rightSource = resolveValueSource(
      rightNode,
      edges,
      seenEdgeKeys,
      state,
      blockId,
      context
    );

    if (leftSource) {
      mergeSources.push(leftSource);
    }
    if (rightSource) {
      mergeSources.push(rightSource);
    }

    if (mergeSources.length > 0) {
      state.residualCounter += 1;
      const residualNodeName = `residual_${state.residualCounter}`;
      addEdge(edges, seenEdgeKeys, mergeSources, residualNodeName, 'add');
      state.provenance.set(targetName, residualNodeName);
    }
    return;
  }

  const source = resolveValueSource(
    right,
    edges,
    seenEdgeKeys,
    state,
    blockId,
    context
  );
  if (source) {
    state.provenance.set(targetName, source);
  }
}

function resolveCallSource(
  callNode: TreeSitter.Node,
  edges: ForwardEdge[],
  seenEdgeKeys: Set<string>,
  state: StatementHandlerContext,
  blockId: string,
  context: ParseContext
): string | undefined {
  const callee = callNode.childForFieldName('function');
  if (!callee) {
    return undefined;
  }

  if (callee.type === 'call' && callee.text.startsWith('getattr(')) {
    pushDiagnostic(
      context.diagnostics,
      context.diagnosticKeys,
      'unsupported-dynamic-call',
      'warning',
      'Dynamic getattr(...) calls are not visualized by the MVP parser.',
      toSourceRange(callNode),
      blockId
    );
    return undefined;
  }

  let moduleLabel: string | undefined;
  if (callee.type === 'attribute') {
    moduleLabel = getSelfAttributeName(callee) ?? callee.text;
  } else if (callee.type === 'identifier') {
    moduleLabel = state.iteratorBindings.get(callee.text) ?? callee.text;
  } else {
    moduleLabel = callee.text;
  }

  const argumentsNode = callNode.childForFieldName('arguments');
  const inputSources = argumentsNode
    ? namedChildren(argumentsNode)
        .map((node) => extractArgumentValue(node) ?? node)
        .map((node) =>
          resolveValueSource(
            node,
            edges,
            seenEdgeKeys,
            state,
            blockId,
            context
          )
        )
        .filter((value): value is string => Boolean(value))
    : [];

  if (moduleLabel) {
    addEdge(
      edges,
      seenEdgeKeys,
      inputSources.length === 0 ? 'input' : inputSources,
      moduleLabel
    );
  }

  return moduleLabel;
}

function resolveValueSource(
  node: TreeSitter.Node | null | undefined,
  edges: ForwardEdge[],
  seenEdgeKeys: Set<string>,
  state: StatementHandlerContext,
  blockId: string,
  context: ParseContext
): string | undefined {
  if (!node) {
    return undefined;
  }

  if (node.type === 'call') {
    return resolveCallSource(
      node,
      edges,
      seenEdgeKeys,
      state,
      blockId,
      context
    );
  }

  if (node.type === 'identifier') {
    return state.provenance.get(node.text) ?? node.text;
  }

  if (node.type === 'attribute') {
    return getSelfAttributeName(node) ?? node.text;
  }

  return node.text;
}

function buildInitialProvenance(parametersNode: TreeSitter.Node): Map<string, string> {
  const provenance = new Map<string, string>();
  const parameters = namedChildren(parametersNode).filter(
    (node) => !isSelfParameter(node)
  );

  parameters.forEach((node, index) => {
    const name = (node.childForFieldName('name') ?? firstIdentifier(node))?.text;
    if (!name) {
      return;
    }

    provenance.set(name, index === 0 ? 'input' : name);
  });

  return provenance;
}

// ---------------------------------------------------------------------------
// Category inference
// ---------------------------------------------------------------------------

/**
 * Infer the category of a block from its name and sub-modules.
 */
function inferCategory(className: string, subModules: SubModule[]): BlockCategory {
  const name = className.toLowerCase();
  const moduleTypes = subModules.map((module) => module.moduleType.toLowerCase());

  if (name.includes('attention') || moduleTypes.some((type) => type.includes('attention'))) {
    return 'attention';
  }
  if (name.includes('ffn') || name.includes('feedforward') || name.includes('mlp')) {
    return 'feedforward';
  }
  if (name.includes('norm') || name.includes('layernorm') || name.includes('rmsnorm')) {
    return 'normalization';
  }
  if (name.includes('embed') || name.includes('token')) {
    return 'embedding';
  }
  if (name.includes('head') || name.includes('lm_head') || name.includes('output')) {
    return 'head';
  }
  if (
    name.includes('transformer') ||
    name.includes('decoder') ||
    name.includes('encoder') ||
    name.includes('model')
  ) {
    return 'container';
  }

  return 'custom';
}

// ---------------------------------------------------------------------------
// Connection inference
// ---------------------------------------------------------------------------

/**
 * Infer top-level connections between blocks by analyzing
 * composition (one block using another as a sub-module).
 */
function inferConnections(blocks: Block[]): BlockConnection[] {
  const connections: BlockConnection[] = [];
  const seenKeys = new Set<string>();

  for (const block of blocks) {
    for (const subModule of block.subModules) {
      if (!subModule.resolvedBlockId) {
        continue;
      }

      const kind = subModule.kind === 'module-list' ? 'repeated' : 'composition';
      const label = subModule.kind === 'module-list'
        ? `${subModule.name}${subModule.repeatExpr ? ` × ${subModule.repeatExpr}` : ''}`
        : subModule.name;
      const key = `${block.id}:${subModule.resolvedBlockId}:${kind}:${label}`;

      if (seenKeys.has(key)) {
        continue;
      }

      seenKeys.add(key);
      connections.push({
        id: `conn_${slugify(block.id)}_${slugify(subModule.resolvedBlockId)}_${slugify(
          `${kind}_${label ?? subModule.name}`
        )}`,
        fromBlockId: block.id,
        toBlockId: subModule.resolvedBlockId,
        fromPort: block.ports.output.name,
        toPort: 'x',
        kind,
        origin: 'code',
        label,
      });
    }
  }

  return connections;
}

function resolveSubModuleTargets(blocks: Block[]): void {
  const blockByClassName = new Map<string, Block>(
    blocks.map((block) => [block.className, block])
  );

  for (const block of blocks) {
    for (const subModule of block.subModules) {
      const normalizedType = stripQualifier(subModule.moduleType);
      const target = blockByClassName.get(normalizedType);
      if (target) {
        subModule.resolvedBlockId = target.id;
      }
    }
  }
}

function namedChildren(node: TreeSitter.Node | null | undefined): TreeSitter.Node[] {
  if (!node) {
    return [];
  }

  return node.namedChildren.filter(
    (child): child is TreeSitter.Node => child !== null
  );
}

function unwrapExpressionStatement(node: TreeSitter.Node): TreeSitter.Node | null {
  if (node.type !== 'expression_statement') {
    return null;
  }

  return namedChildren(node)[0] ?? null;
}

function resolveAssignmentTargetName(
  node: TreeSitter.Node | null | undefined
): string | undefined {
  if (!node) {
    return undefined;
  }

  if (node.type === 'identifier') {
    return node.text;
  }

  return getSelfAttributeName(node);
}

function getSelfAttributeName(
  node: TreeSitter.Node | null | undefined
): string | undefined {
  if (!node || node.type !== 'attribute') {
    return undefined;
  }

  const objectNode = node.childForFieldName('object');
  const attributeNode = node.childForFieldName('attribute');
  if (objectNode?.text !== 'self' || !attributeNode) {
    return undefined;
  }

  return attributeNode.text;
}

function firstIdentifier(node: TreeSitter.Node): TreeSitter.Node | null {
  if (node.type === 'identifier') {
    return node;
  }

  return namedChildren(node).find((child) => child.type === 'identifier') ?? null;
}

function isSelfParameter(node: TreeSitter.Node): boolean {
  return node.type === 'identifier' && node.text === 'self';
}

function isSplatParameter(node: TreeSitter.Node): boolean {
  return (
    node.type === 'list_splat_pattern' ||
    node.type === 'dictionary_splat_pattern'
  );
}

function extractArgumentValue(node: TreeSitter.Node): TreeSitter.Node | null {
  if (node.type === 'keyword_argument') {
    return node.childForFieldName('value');
  }

  return node;
}

function isUnsupportedControlFlow(node: TreeSitter.Node): boolean {
  return new Set([
    'if_statement',
    'while_statement',
    'try_statement',
    'with_statement',
    'match_statement',
  ]).has(node.type);
}

function classifyParameterValue(
  node: TreeSitter.Node | null | undefined
): { valueType: BlockParamValueType; editable: boolean } {
  if (!node) {
    return { valueType: 'expression', editable: false };
  }

  if (node.type === 'integer' || node.type === 'float') {
    return { valueType: 'number', editable: true };
  }

  const unaryChildren = namedChildren(node);
  if (
    node.type === 'unary_operator' &&
    unaryChildren.length === 1 &&
    ['integer', 'float'].includes(unaryChildren[0].type)
  ) {
    return { valueType: 'number', editable: true };
  }

  if (node.type === 'string') {
    return { valueType: 'string', editable: true };
  }

  if (node.type === 'true' || node.type === 'false') {
    return { valueType: 'boolean', editable: true };
  }

  if (node.type === 'none') {
    return { valueType: 'none', editable: true };
  }

  return { valueType: 'expression', editable: false };
}

function addEdge(
  edges: ForwardEdge[],
  seenKeys: Set<string>,
  from: string | string[],
  to: string,
  op?: string
): void {
  const normalizedFrom = Array.isArray(from) ? [...new Set(from)] : from;
  const key = `${Array.isArray(normalizedFrom) ? normalizedFrom.join('|') : normalizedFrom}->${to}:${op ?? ''}`;

  if (seenKeys.has(key)) {
    return;
  }

  seenKeys.add(key);
  edges.push({
    from:
      Array.isArray(normalizedFrom) && normalizedFrom.length === 1
        ? normalizedFrom[0]
        : normalizedFrom,
    to,
    op,
  });
}

function pushDiagnostic(
  diagnostics: ParseDiagnostic[],
  keys: Set<string>,
  code: string,
  severity: ParseDiagnostic['severity'],
  message: string,
  range: SourceRange,
  blockId?: string
): void {
  const key = `${code}:${range.startLine}:${range.startCol}:${message}`;
  if (keys.has(key)) {
    return;
  }

  keys.add(key);
  diagnostics.push({
    code,
    severity,
    message,
    range,
    blockId,
  });
}

function stripQualifier(value: string): string {
  const parts = value.split('.');
  return parts[parts.length - 1] ?? value;
}

function compareDiagnostics(a: ParseDiagnostic, b: ParseDiagnostic): number {
  if (a.range.startLine !== b.range.startLine) {
    return a.range.startLine - b.range.startLine;
  }

  return a.range.startCol - b.range.startCol;
}

function toSourceRange(node: TreeSitter.Node): SourceRange {
  return {
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    startCol: node.startPosition.column,
    endCol: node.endPosition.column,
  };
}

function slugify(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}
