import { validateCanvasParamValue } from '../editor/paramWriter';
import { getOperationSpec } from '../graph/operationSpecs';
import {
  Block,
  BlockConnection,
  BlockModel,
  BlockParam,
  LibraryModuleSpec,
  LibraryRegistry,
  OperationKind,
  PortSpec,
} from '../parser/types';

interface PortBinding {
  port: PortSpec;
  connections: BlockConnection[];
}

interface PreparedGenerationBlock {
  block: Block;
  instanceName?: string;
  outputVar: string;
  constructorArgs: string[];
  repeatCount?: number;
  moduleSpec?: LibraryModuleSpec;
  operationKind?: OperationKind;
  inputBindings: Map<string, string[]>;
  paramValues: Map<string, string>;
}

export type CodegenValidationResult =
  | {
      ok: true;
      rootClassName: string;
      blocks: PreparedGenerationBlock[];
      usedClassNames: string[];
      finalOutputVar: string;
      needsCausalMaskHelper: boolean;
    }
  | {
      ok: false;
      issues: string[];
    };

export function validateGeneratableModel(
  model: BlockModel,
  registry: LibraryRegistry | undefined,
  rootClassName: string
): CodegenValidationResult {
  const issues: string[] = [];
  const normalizedRootClassName = rootClassName.trim();

  if (!registry || !registry.importPath || registry.modules.length === 0) {
    issues.push('Load a valid module library before generating code.');
  }

  if (!normalizedRootClassName) {
    issues.push('Root Class Name cannot be empty.');
  } else if (!isValidPythonIdentifier(normalizedRootClassName)) {
    issues.push('Root Class Name must be a valid Python class identifier.');
  }

  const nongeneratableCanvasBlocks = model.blocks.filter(
    (block) => block.origin === 'canvas' && !block.generatable
  );
  if (nongeneratableCanvasBlocks.length > 0) {
    issues.push(
      `Delete or replace nongeneratable canvas modules: ${nongeneratableCanvasBlocks
        .map((block) => block.label)
        .join(', ')}.`
    );
  }

  const candidateBlocks = model.blocks.filter((block) => block.generatable);
  if (candidateBlocks.length === 0) {
    issues.push('The canvas does not contain any generatable nodes.');
  }

  if (issues.length > 0 || !registry) {
    return { ok: false, issues };
  }

  const blockIds = new Set(candidateBlocks.map((block) => block.id));
  const connections = model.connections.filter(
    (connection) =>
      blockIds.has(connection.fromBlockId) &&
      blockIds.has(connection.toBlockId)
  );
  const blockIndex = new Map(model.blocks.map((block, index) => [block.id, index]));
  const blocksById = new Map(candidateBlocks.map((block) => [block.id, block]));
  const modulesByKey = new Map(
    registry.modules.map((moduleSpec) => [moduleSpec.key, moduleSpec])
  );

  const incomingByPort = new Map<string, Map<string, BlockConnection[]>>();
  const outgoingByBlock = new Map<string, BlockConnection[]>();
  const reverseByBlock = new Map<string, BlockConnection[]>();

  for (const block of candidateBlocks) {
    incomingByPort.set(block.id, new Map());
    outgoingByBlock.set(block.id, []);
    reverseByBlock.set(block.id, []);
  }

  for (const connection of connections) {
    const source = blocksById.get(connection.fromBlockId);
    const target = blocksById.get(connection.toBlockId);
    if (!source || !target) {
      continue;
    }

    outgoingByBlock.get(source.id)?.push(connection);
    reverseByBlock.get(target.id)?.push(connection);
    const targetPorts = incomingByPort.get(target.id)!;
    targetPorts.set(connection.toPort, [
      ...(targetPorts.get(connection.toPort) ?? []),
      connection,
    ]);
  }

  const topologicalOrder = computeTopologicalOrder(candidateBlocks, connections, blockIndex);
  if (topologicalOrder.length !== candidateBlocks.length) {
    issues.push('The generation graph contains a cycle and cannot be emitted.');
  }

  const outputVarCounts = new Map<string, number>();
  const instanceNameCounts = new Map<string, number>();
  const preparedBlocks: PreparedGenerationBlock[] = [];
  const rootBlocks = new Set<string>();
  const needsCausalMaskKinds = new Set<OperationKind>();
  const outputVarByBlockId = new Map<string, string>();

  for (const block of topologicalOrder) {
    outputVarByBlockId.set(block.id, createOutputVar(block, outputVarCounts));
  }

  for (const block of topologicalOrder) {
    const prepared = prepareBlock(
      block,
      modulesByKey,
      incomingByPort.get(block.id) ?? new Map(),
      blocksById,
      outputVarByBlockId,
      issues,
      instanceNameCounts,
      rootBlocks,
      needsCausalMaskKinds
    );

    if (prepared) {
      preparedBlocks.push(prepared);
    }
  }

  const terminalTensorBlocks = candidateBlocks.filter((block) => {
    if (block.ports.output.kind !== 'tensor') {
      return false;
    }
    return (outgoingByBlock.get(block.id) ?? []).length === 0;
  });

  if (terminalTensorBlocks.length !== 1) {
    issues.push(
      terminalTensorBlocks.length === 0
        ? 'The generation graph must produce exactly one final tensor output.'
        : 'Multiple tensor outputs detected. Merge branches with ResidualAdd or Concat before generating.'
    );
  }

  if (rootBlocks.size === 0) {
    issues.push('At least one node must consume the external forward input x.');
  }

  if (preparedBlocks.length > 0 && terminalTensorBlocks.length === 1) {
    const reachableFromInput = traverseForward(rootBlocks, outgoingByBlock);
    const reachesFinal = traverseBackward(
      new Set([terminalTensorBlocks[0].id]),
      reverseByBlock
    );
    for (const block of candidateBlocks) {
      if (!reachableFromInput.has(block.id)) {
        issues.push(`Node "${block.label}" is not reachable from the external input x.`);
      }
      if (!reachesFinal.has(block.id)) {
        issues.push(`Node "${block.label}" does not contribute to the final tensor output.`);
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues: dedupeIssues(issues) };
  }

  const usedClassNames = Array.from(
    new Set(
      preparedBlocks
        .map((preparedBlock) => preparedBlock.moduleSpec?.className)
        .filter((value): value is string => Boolean(value))
    )
  ).sort((left, right) => left.localeCompare(right));
  const terminalPreparedBlock = preparedBlocks.find(
    (preparedBlock) => preparedBlock.block.id === terminalTensorBlocks[0].id
  )!;

  return {
    ok: true,
    rootClassName: normalizedRootClassName,
    blocks: preparedBlocks,
    usedClassNames,
    finalOutputVar: terminalPreparedBlock.outputVar,
    needsCausalMaskHelper:
      needsCausalMaskKinds.has('attention_mask'),
  };
}

export function generateModelCode(
  model: BlockModel,
  registry: LibraryRegistry,
  rootClassName: string
): { ok: true; code: string } | { ok: false; issues: string[] } {
  const validation = validateGeneratableModel(model, registry, rootClassName);
  if (!validation.ok) {
    return validation;
  }

  const initLines = validation.blocks
    .filter((preparedBlock) => preparedBlock.block.nodeKind === 'library')
    .map((preparedBlock) => {
      const args = preparedBlock.constructorArgs.join(', ');

      if (
        preparedBlock.moduleSpec?.generationKind === 'repeatable' &&
        typeof preparedBlock.repeatCount === 'number'
      ) {
        const constructorInvocation = `${preparedBlock.moduleSpec.className}(${args})`;
        return `self.${preparedBlock.instanceName} = nn.ModuleList([${constructorInvocation} for _ in range(${preparedBlock.repeatCount})])`;
      }

      return `self.${preparedBlock.instanceName} = ${preparedBlock.moduleSpec!.className}(${args})`;
    });

  const forwardLines = validation.blocks.flatMap((preparedBlock) =>
    emitForwardLines(preparedBlock)
  );

  const importLine = `from ${registry.importPath} import ${validation.usedClassNames.join(', ')}`;
  const sections = [
    'import torch',
    'import torch.nn as nn',
    importLine,
    '',
    '',
    `class ${validation.rootClassName}(nn.Module):`,
    '    def __init__(self):',
    '        super().__init__()',
    ...initLines.map((line) => `        ${line}`),
    '',
    '    def forward(self, x, attention_mask=None):',
    ...forwardLines.map((line) => `        ${line}`),
    `        return ${validation.finalOutputVar}`,
  ];

  if (validation.needsCausalMaskHelper) {
    sections.push(
      '',
      '    def _build_causal_attention_mask(self, x):',
      '        seq_len = x.shape[1]',
      '        return torch.triu(',
      '            torch.ones((seq_len, seq_len), dtype=torch.bool, device=x.device),',
      '            diagonal=1,',
      '        )'
    );
  }

  sections.push('');

  return {
    ok: true,
    code: sections.join('\n'),
  };
}

function prepareBlock(
  block: Block,
  modulesByKey: Map<string, LibraryModuleSpec>,
  incomingByPort: Map<string, BlockConnection[]>,
  blocksById: Map<string, Block>,
  outputVarByBlockId: Map<string, string>,
  issues: string[],
  instanceNameCounts: Map<string, number>,
  rootBlocks: Set<string>,
  needsCausalMaskKinds: Set<OperationKind>
): PreparedGenerationBlock | undefined {
  const inputBindings = new Map<string, string[]>();
  const paramValues = new Map<string, string>();
  const params = block.canvasParams ?? block.params;
  const outputVar = outputVarByBlockId.get(block.id) ?? createOutputVar(block, new Map());

  for (const inputPort of block.ports.inputs) {
    const portConnections = [...(incomingByPort.get(inputPort.name) ?? [])];
    const binding = validateAndResolveInputPort(
      block,
      inputPort,
      portConnections,
      blocksById,
      outputVarByBlockId,
      issues,
      rootBlocks
    );
    if (!binding) {
      continue;
    }
    inputBindings.set(inputPort.name, binding);
  }

  if (block.nodeKind === 'operation') {
    const operationSpec = getOperationSpec(block.operationKind!);
    for (const param of params) {
      const validation = resolveCanvasParam(param, block.label);
      if (validation.issue) {
        issues.push(validation.issue);
        continue;
      }
      if (validation.value) {
        paramValues.set(param.name, validation.value);
      }
    }

    if (block.operationKind === 'attention_mask') {
      const mode = normalizeOperationMode(paramValues.get('mode'));
      if (!mode) {
        issues.push(
          `Operation "${block.label}" expects mode to be runtime, runtime_or_causal, or causal.`
        );
      } else if (mode === 'causal' || mode === 'runtime_or_causal') {
        needsCausalMaskKinds.add('attention_mask');
      }
    }

    return {
      block,
      outputVar,
      constructorArgs: [],
      operationKind: operationSpec.kind,
      inputBindings,
      paramValues,
    };
  }

  const libraryKey = block.libraryKey;
  const moduleSpec = libraryKey ? modulesByKey.get(libraryKey) : undefined;
  if (!libraryKey || !moduleSpec) {
    issues.push(`Module "${block.label}" is not bound to the current module library.`);
    return undefined;
  }

  if (
    moduleSpec.generationKind === 'repeatable' &&
    !isValidRepeatableContract(moduleSpec)
  ) {
    issues.push(
      `Repeatable module "${block.label}" must declare exactly one tensor input port and one tensor output port.`
    );
  }

  const instanceName = createStableInstanceName(
    block.instanceName || block.label,
    instanceNameCounts
  );
  const constructorArgs: string[] = [];
  let repeatCount: number | undefined;

  for (const param of params) {
    if (param.name === 'repeat_count') {
      const repeatValidation = resolveRepeatCount(param, block.label);
      if (repeatValidation.issue) {
        issues.push(repeatValidation.issue);
      } else {
        repeatCount = repeatValidation.value;
      }
      continue;
    }

    const validation = resolveCanvasParam(param, block.label);
    if (validation.issue) {
      issues.push(validation.issue);
      continue;
    }

    if (validation.value) {
      constructorArgs.push(`${param.name}=${validation.value}`);
      paramValues.set(param.name, validation.value);
    }
  }

  if (moduleSpec.generationKind === 'repeatable' && typeof repeatCount === 'undefined') {
    issues.push(`Repeatable module "${block.label}" is missing repeat_count.`);
  }

  return {
    block,
    moduleSpec,
    instanceName,
    outputVar,
    constructorArgs,
    repeatCount,
    inputBindings,
    paramValues,
  };
}

function emitForwardLines(preparedBlock: PreparedGenerationBlock): string[] {
  if (preparedBlock.block.nodeKind === 'operation') {
    return emitOperationLines(preparedBlock);
  }

  const kwargs = preparedBlock.block.ports.inputs.flatMap((port) => {
    const values = preparedBlock.inputBindings.get(port.name) ?? [];
    if (values.length === 0) {
      return [];
    }
    return [`${port.name}=${values[0]}`];
  });

  if (preparedBlock.moduleSpec?.generationKind === 'repeatable') {
    const seedValue = preparedBlock.inputBindings.get('x')?.[0] ?? 'x';
    return [
      `${preparedBlock.outputVar} = ${seedValue}`,
      `for block in self.${preparedBlock.instanceName}:`,
      `    ${preparedBlock.outputVar} = block(x=${preparedBlock.outputVar})`,
    ];
  }

  return [
    `${preparedBlock.outputVar} = self.${preparedBlock.instanceName}(${kwargs.join(', ')})`,
  ];
}

function emitOperationLines(preparedBlock: PreparedGenerationBlock): string[] {
  switch (preparedBlock.operationKind) {
    case 'residual_add': {
      const inputs = preparedBlock.inputBindings.get('inputs') ?? [];
      return [`${preparedBlock.outputVar} = ${inputs.join(' + ')}`];
    }

    case 'concat': {
      const inputs = preparedBlock.inputBindings.get('inputs') ?? [];
      const dim = preparedBlock.paramValues.get('dim') ?? '-1';
      return [
        `${preparedBlock.outputVar} = torch.cat([${inputs.join(', ')}], dim=${dim})`,
      ];
    }

    case 'attention_mask': {
      const mode =
        normalizeOperationMode(
          preparedBlock.paramValues.get('mode') ?? '"runtime_or_causal"'
        ) ?? 'runtime_or_causal';
      const source = preparedBlock.inputBindings.get('x')?.[0] ?? 'x';

      if (mode === 'runtime') {
        return [`${preparedBlock.outputVar} = attention_mask`];
      }
      if (mode === 'causal') {
        return [
          `${preparedBlock.outputVar} = self._build_causal_attention_mask(${source})`,
        ];
      }
      return [
        `${preparedBlock.outputVar} = attention_mask if attention_mask is not None else self._build_causal_attention_mask(${source})`,
      ];
    }

    default:
      return [];
  }
}

function validateAndResolveInputPort(
  block: Block,
  inputPort: PortSpec,
  connections: BlockConnection[],
  blocksById: Map<string, Block>,
  outputVarByBlockId: Map<string, string>,
  issues: string[],
  rootBlocks: Set<string>
): string[] | undefined {
  if (connections.length > 0) {
    const resolvedValues = connections.map((connection) => {
      const sourceBlock = blocksById.get(connection.fromBlockId)!;
      if (sourceBlock.ports.output.name !== connection.fromPort) {
        issues.push(
          `Connection into "${block.label}.${inputPort.name}" references unknown source port "${connection.fromPort}".`
        );
      }
      if (sourceBlock.ports.output.kind !== inputPort.kind) {
        issues.push(
          `Connection from "${sourceBlock.label}.${connection.fromPort}" to "${block.label}.${inputPort.name}" mixes ${sourceBlock.ports.output.kind} and ${inputPort.kind} ports.`
        );
      }
      return outputVarByBlockId.get(sourceBlock.id) ?? `${sourceBlock.id}_out`;
    });

    if (inputPort.cardinality === 'one' && resolvedValues.length > 1) {
      issues.push(
        `Port "${block.label}.${inputPort.name}" accepts only one incoming connection.`
      );
    }
    if (inputPort.cardinality === 'many' && resolvedValues.length < 2) {
      issues.push(
        `Port "${block.label}.${inputPort.name}" requires at least two incoming connections.`
      );
    }
    return resolvedValues;
  }

  if (!inputPort.required) {
    return [];
  }

  if (inputPort.kind === 'tensor' && inputPort.name === 'x') {
    rootBlocks.add(block.id);
    return ['x'];
  }

  issues.push(`Node "${block.label}" is missing required input "${inputPort.name}".`);
  return [];
}

function computeTopologicalOrder(
  candidateBlocks: Block[],
  connections: BlockModel['connections'],
  blockIndex: Map<string, number>
): Block[] {
  const blockById = new Map(candidateBlocks.map((block) => [block.id, block]));
  const incoming = new Map(candidateBlocks.map((block) => [block.id, 0]));
  const outgoing = new Map<string, string[]>();

  for (const block of candidateBlocks) {
    outgoing.set(block.id, []);
  }

  for (const connection of connections) {
    outgoing.get(connection.fromBlockId)?.push(connection.toBlockId);
    incoming.set(
      connection.toBlockId,
      (incoming.get(connection.toBlockId) ?? 0) + 1
    );
  }

  const queue = candidateBlocks
    .filter((block) => (incoming.get(block.id) ?? 0) === 0)
    .sort(
      (left, right) =>
        (blockIndex.get(left.id) ?? 0) - (blockIndex.get(right.id) ?? 0)
    )
    .map((block) => block.id);
  const order: Block[] = [];

  while (queue.length > 0) {
    const blockId = queue.shift()!;
    const block = blockById.get(blockId);
    if (!block) {
      continue;
    }

    order.push(block);
    const targets = (outgoing.get(blockId) ?? []).slice().sort(
      (left, right) =>
        (blockIndex.get(left) ?? 0) - (blockIndex.get(right) ?? 0)
    );

    for (const targetId of targets) {
      const nextIncoming = (incoming.get(targetId) ?? 0) - 1;
      incoming.set(targetId, nextIncoming);
      if (nextIncoming === 0) {
        queue.push(targetId);
      }
    }
  }

  return order;
}

function resolveCanvasParam(
  param: BlockParam,
  blockLabel: string
): { value?: string; issue?: string } {
  const rawValue = (param.currentValue ?? param.defaultValue ?? '').trim();

  if (!rawValue) {
    if (param.required) {
      return {
        issue: `Module "${blockLabel}" is missing required parameter "${param.name}".`,
      };
    }
    return {};
  }

  const validation = validateCanvasParamValue(param, rawValue);
  if (!validation.ok) {
    return {
      issue: `Module "${blockLabel}" has an invalid value for "${param.name}": ${validation.message}`,
    };
  }

  return {
    value: validation.replacement,
  };
}

function resolveRepeatCount(
  param: BlockParam,
  blockLabel: string
): { value?: number; issue?: string } {
  const rawValue = (param.currentValue ?? param.defaultValue ?? '').trim();
  if (!rawValue) {
    return {
      issue: `Module "${blockLabel}" is missing repeat_count.`,
    };
  }

  if (!/^\d+$/.test(rawValue)) {
    return {
      issue: `Module "${blockLabel}" expects repeat_count to be a positive integer.`,
    };
  }

  const parsed = Number(rawValue);
  if (parsed < 1) {
    return {
      issue: `Module "${blockLabel}" expects repeat_count to be at least 1.`,
    };
  }

  return {
    value: parsed,
  };
}

function normalizeOperationMode(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim();
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('\'') && trimmed.endsWith('\''))
      ? trimmed.slice(1, -1)
      : trimmed;
  if (
    unquoted === 'runtime' ||
    unquoted === 'runtime_or_causal' ||
    unquoted === 'causal'
  ) {
    return unquoted;
  }
  return undefined;
}

function traverseForward(
  seeds: Set<string>,
  outgoing: Map<string, BlockConnection[]>
): Set<string> {
  const visited = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const blockId = queue.shift()!;
    if (visited.has(blockId)) {
      continue;
    }
    visited.add(blockId);
    for (const connection of outgoing.get(blockId) ?? []) {
      if (!visited.has(connection.toBlockId)) {
        queue.push(connection.toBlockId);
      }
    }
  }
  return visited;
}

function traverseBackward(
  seeds: Set<string>,
  reverse: Map<string, BlockConnection[]>
): Set<string> {
  const visited = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const blockId = queue.shift()!;
    if (visited.has(blockId)) {
      continue;
    }
    visited.add(blockId);
    for (const connection of reverse.get(blockId) ?? []) {
      if (!visited.has(connection.fromBlockId)) {
        queue.push(connection.fromBlockId);
      }
    }
  }
  return visited;
}

function createStableInstanceName(
  seed: string,
  usedNames: Map<string, number>
): string {
  const baseName = slugify(seed) || 'block';
  const count = (usedNames.get(baseName) ?? 0) + 1;
  usedNames.set(baseName, count);
  return count === 1 ? baseName : `${baseName}_${count}`;
}

function createOutputVar(
  block: Block,
  outputVarCounts: Map<string, number>
): string {
  if (block.nodeKind === 'library') {
    return `${slugify(block.instanceName || block.label) || 'block'}_out`;
  }

  const baseName = block.operationKind ?? 'operation';
  const count = (outputVarCounts.get(baseName) ?? 0) + 1;
  outputVarCounts.set(baseName, count);
  return `${baseName}_${count}`;
}

function isValidRepeatableContract(moduleSpec: LibraryModuleSpec): boolean {
  return (
    moduleSpec.inputs.length === 1 &&
    moduleSpec.inputs[0].kind === 'tensor' &&
    moduleSpec.inputs[0].name === 'x' &&
    moduleSpec.output.kind === 'tensor'
  );
}

function isValidPythonIdentifier(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

function slugify(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function dedupeIssues(issues: string[]): string[] {
  return Array.from(new Set(issues));
}
