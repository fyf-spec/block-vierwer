import {
  clonePorts,
  getDefaultLibraryPorts,
  getOperationSpec,
  listOperationSpecs,
} from './operationSpecs';
import type {
  Block,
  BlockCategory,
  BlockConnection,
  BlockModel,
  BlockParam,
  CanvasBlockDraft,
  CanvasBlockUpdateDraft,
  CanvasConnectionDraft,
  CanvasPosition,
  LibraryModuleSpec,
  OperationKind,
  SourceRange,
} from './types';

const CANVAS_SOURCE_RANGE: SourceRange = {
  startLine: 0,
  endLine: 0,
  startCol: 0,
  endCol: 0,
};

export function createCanvasBlockId(label: string): string {
  const trimmedLabel = label.trim() || 'CanvasModule';
  return `canvas_${slugify(trimmedLabel)}_${createUniqueSuffix()}`;
}

export function createCanvasConnectionId(
  sourceBlockId: string,
  sourcePort: string,
  targetBlockId: string,
  targetPort: string
): string {
  return `canvas_edge_${slugify(sourceBlockId)}_${slugify(sourcePort)}_${slugify(targetBlockId)}_${slugify(targetPort)}_${createUniqueSuffix()}`;
}

export function createLibraryCanvasDraft(
  moduleSpec: LibraryModuleSpec,
  position: CanvasPosition
): CanvasBlockDraft {
  const label = moduleSpec.label.trim() || moduleSpec.className;
  const params = moduleSpec.params.map((param) => ({
    name: param.name,
    type: param.type,
    defaultValue: param.defaultValue,
    currentValue: param.defaultValue ?? '',
    required: param.required,
    editable: param.valueType !== 'expression',
    valueType: param.valueType,
  }));

  if (
    moduleSpec.generationKind === 'repeatable' &&
    !params.some((param) => param.name === 'repeat_count')
  ) {
    params.unshift({
      name: 'repeat_count',
      type: 'int',
      defaultValue: '2',
      currentValue: '2',
      required: true,
      editable: true,
      valueType: 'number',
    });
  }

  return {
    id: createCanvasBlockId(label),
    label,
    className: moduleSpec.className,
    position,
    category: moduleSpec.category,
    nodeKind: 'library',
    libraryKey: moduleSpec.key,
    instanceName: slugify(label) || 'block',
    generatable: true,
    generationKind: moduleSpec.generationKind,
    ports: {
      inputs: moduleSpec.inputs.map((port) => ({ ...port })),
      output: { ...moduleSpec.output },
    },
    params,
    canvasParams: cloneParams(params),
  };
}

export function createOperationCanvasDraft(
  operationKind: OperationKind,
  position: CanvasPosition
): CanvasBlockDraft {
  const spec = getOperationSpec(operationKind);
  return {
    id: createCanvasBlockId(spec.label),
    label: spec.label,
    className: spec.label,
    position,
    category: spec.category,
    nodeKind: 'operation',
    operationKind: spec.kind,
    instanceName: slugify(spec.label) || 'operation',
    generatable: true,
    generationKind: 'single',
    ports: clonePorts(spec.ports),
    params: spec.params.map((param) => ({ ...param })),
    canvasParams: spec.params.map((param) => ({ ...param })),
  };
}

export function createCanvasBlock(draft: CanvasBlockDraft): Block {
  const label = draft.label.trim() || 'CanvasModule';
  const operationSpec =
    draft.nodeKind === 'operation' && draft.operationKind
      ? getOperationSpec(draft.operationKind)
      : undefined;
  const params = cloneParams(
    draft.canvasParams ?? draft.params ?? operationSpec?.params ?? []
  );

  return {
    id: draft.id ?? createCanvasBlockId(label),
    label,
    className: draft.className ?? operationSpec?.label ?? label,
    category: draft.category ?? operationSpec?.category ?? 'custom',
    origin: 'canvas',
    nodeKind: draft.nodeKind ?? 'library',
    operationKind: draft.operationKind,
    libraryKey: draft.libraryKey,
    instanceName: (draft.instanceName ?? slugify(label)) || 'block',
    generatable: draft.generatable ?? draft.nodeKind === 'operation',
    generationKind: draft.generationKind ?? 'single',
    ports: clonePorts(
      draft.ports ?? operationSpec?.ports ?? getDefaultLibraryPorts()
    ),
    sourceRange: CANVAS_SOURCE_RANGE,
    params,
    canvasParams: cloneParams(params),
    subModules: [],
    forwardFlow: [],
    position: draft.position,
  };
}

export function applyCanvasBlockCreate(
  model: BlockModel,
  draft: CanvasBlockDraft
): BlockModel {
  const block = createCanvasBlock(draft);

  return {
    ...model,
    blocks: [...model.blocks.filter((candidate) => candidate.id !== block.id), block],
  };
}

export function applyCanvasBlockUpdate(
  model: BlockModel,
  payload: CanvasBlockUpdateDraft
): BlockModel {
  const nextLabel = payload.label.trim();

  return {
    ...model,
    blocks: model.blocks.map((block) =>
      block.id === payload.blockId && block.origin === 'canvas'
        ? {
            ...block,
            label: nextLabel || block.label,
            className:
              block.nodeKind === 'operation'
                ? block.className
                : nextLabel || block.className,
            category: payload.category,
            position: payload.position ?? block.position,
            instanceName: payload.instanceName?.trim() || block.instanceName,
          }
        : block
    ),
  };
}

export function applyCanvasParamUpdate(
  model: BlockModel,
  blockId: string,
  paramName: string,
  nextValue: string
): BlockModel {
  return {
    ...model,
    blocks: model.blocks.map((block) =>
      block.id === blockId
        ? {
            ...block,
            params: updateParamList(block.params, paramName, nextValue),
            canvasParams: updateParamList(
              block.canvasParams ?? block.params,
              paramName,
              nextValue
            ),
          }
        : block
    ),
  };
}

export function applyBlockDelete(
  model: BlockModel,
  blockId: string
): BlockModel {
  return {
    ...model,
    blocks: model.blocks.filter((block) => block.id !== blockId),
    connections: model.connections.filter(
      (connection) =>
        connection.fromBlockId !== blockId && connection.toBlockId !== blockId
    ),
  };
}

export function applyBlockPositionUpdate(
  model: BlockModel,
  blockId: string,
  position: CanvasPosition
): BlockModel {
  return {
    ...model,
    blocks: model.blocks.map((block) =>
      block.id === blockId ? { ...block, position } : block
    ),
  };
}

export function applyCanvasConnectionUpsert(
  model: BlockModel,
  payload: CanvasConnectionDraft
): BlockModel {
  const existingConnection = model.connections.find(
    (connection) =>
      connection.id === payload.connectionId ||
      connection.id === payload.replaceConnectionId
  );
  const connectionId =
    payload.connectionId ??
    payload.replaceConnectionId ??
    existingConnection?.id ??
    createCanvasConnectionId(
      payload.sourceBlockId,
      payload.sourcePort,
      payload.targetBlockId,
      payload.targetPort
    );
  const label = normalizeLabel(payload.label ?? existingConnection?.label);
  const nextConnection: BlockConnection = {
    id: connectionId,
    fromBlockId: payload.sourceBlockId,
    toBlockId: payload.targetBlockId,
    fromPort: payload.sourcePort,
    toPort: payload.targetPort,
    kind: 'custom',
    origin: 'canvas',
    label,
  };

  return {
    ...model,
    connections: [
      ...model.connections.filter(
        (connection) =>
          connection.id !== payload.connectionId &&
          connection.id !== payload.replaceConnectionId
      ),
      nextConnection,
    ],
  };
}

export function applyConnectionDelete(
  model: BlockModel,
  connectionId: string
): BlockModel {
  return {
    ...model,
    connections: model.connections.filter(
      (connection) => connection.id !== connectionId
    ),
  };
}

export function getNextCanvasPosition(model: BlockModel | null): CanvasPosition {
  const canvasBlocks = (model?.blocks ?? []).filter((block) => block.origin === 'canvas');
  const index = canvasBlocks.length;
  return {
    x: 120 + (index % 2) * 340,
    y: 120 + Math.floor(index / 2) * 220,
  };
}

export function listPaletteOperations() {
  return listOperationSpecs();
}

function updateParamList(
  params: BlockParam[],
  paramName: string,
  nextValue: string
): BlockParam[] {
  return cloneParams(params).map((param) =>
    param.name === paramName
      ? {
          ...param,
          currentValue: nextValue,
        }
      : param
  );
}

function cloneParams(params: BlockParam[]): BlockParam[] {
  return params.map((param) => ({ ...param }));
}

function normalizeLabel(label: string | undefined): string | undefined {
  const trimmed = label?.trim();
  return trimmed ? trimmed : undefined;
}

function slugify(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function createUniqueSuffix(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export const CANVAS_BLOCK_CATEGORIES: BlockCategory[] = [
  'attention',
  'feedforward',
  'normalization',
  'embedding',
  'head',
  'container',
  'custom',
];
