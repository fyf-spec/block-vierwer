import {
  clonePorts,
  getDefaultLibraryPorts,
  getOperationSpec,
} from '../graph/operationSpecs';
import {
  Block,
  BlockConnection,
  BlockModel,
  BlockOrigin,
  BlockParam,
  CanvasBlockDraft,
  CanvasPosition,
  SourceRange,
} from '../parser/types';

export interface CanvasBlockDefinition extends CanvasBlockDraft {
  id: string;
}

export interface CanvasGraphState {
  hiddenBlockIds: string[];
  hiddenConnectionIds: string[];
  virtualBlocks: CanvasBlockDefinition[];
  virtualConnections: BlockConnection[];
  blockParamOverrides: Record<string, Record<string, string>>;
}

const CANVAS_SOURCE_RANGE: SourceRange = {
  startLine: 0,
  endLine: 0,
  startCol: 0,
  endCol: 0,
};

export function createEmptyCanvasGraphState(): CanvasGraphState {
  return {
    hiddenBlockIds: [],
    hiddenConnectionIds: [],
    virtualBlocks: [],
    virtualConnections: [],
    blockParamOverrides: {},
  };
}

export function mergeCanvasGraphState(
  baseModel: BlockModel,
  graphState: CanvasGraphState,
  savedLayout: Record<string, CanvasPosition>
): BlockModel {
  const hiddenBlockIds = new Set(graphState.hiddenBlockIds);
  const codeBlocks = baseModel.blocks
    .filter((block) => !hiddenBlockIds.has(block.id))
    .map((block) => ({
      ...block,
      origin: normalizeOrigin(block.origin, 'code'),
      nodeKind: block.nodeKind ?? 'library',
      generationKind: block.generationKind ?? 'single',
      instanceName: block.instanceName || slugify(block.label || block.className),
      generatable: block.generatable ?? false,
      ports: clonePorts(block.ports),
      position: savedLayout[block.id] ?? block.position,
    }));

  const virtualBlocks = graphState.virtualBlocks
    .filter((block) => !hiddenBlockIds.has(block.id))
    .map((block) => toCanvasBlock(block, savedLayout[block.id] ?? block.position));

  const visibleBlockIds = new Set(
    [...codeBlocks, ...virtualBlocks].map((block) => block.id)
  );
  const hiddenConnectionIds = new Set(graphState.hiddenConnectionIds);

  const codeConnections = baseModel.connections
    .filter(
      (connection) =>
        !hiddenConnectionIds.has(connection.id) &&
        visibleBlockIds.has(connection.fromBlockId) &&
        visibleBlockIds.has(connection.toBlockId)
    )
    .map((connection) => ({
      ...connection,
      fromPort: connection.fromPort || 'x',
      toPort: connection.toPort || 'x',
      origin: normalizeOrigin(connection.origin, 'code'),
    }));

  const virtualConnections = graphState.virtualConnections
    .filter(
      (connection) =>
        visibleBlockIds.has(connection.fromBlockId) &&
        visibleBlockIds.has(connection.toBlockId)
    )
    .map((connection) => ({
      ...connection,
      fromPort: connection.fromPort || 'x',
      toPort: connection.toPort || 'x',
      origin: normalizeOrigin(connection.origin, 'canvas'),
    }));

  return {
    ...baseModel,
    blocks: [...codeBlocks, ...virtualBlocks],
    connections: [...codeConnections, ...virtualConnections],
  };
}

export function pruneCanvasGraphState(
  graphState: CanvasGraphState,
  baseModel: BlockModel
): CanvasGraphState {
  const baseBlockIds = new Set(baseModel.blocks.map((block) => block.id));
  const baseConnectionIds = new Set(baseModel.connections.map((connection) => connection.id));
  const virtualBlocks = graphState.virtualBlocks.map((block) =>
    createCanvasBlockDefinition(block)
  );
  const virtualBlockIds = new Set(virtualBlocks.map((block) => block.id));
  const allBlockIds = new Set([...baseBlockIds, ...virtualBlockIds]);

  return {
    hiddenBlockIds: graphState.hiddenBlockIds.filter((blockId) => baseBlockIds.has(blockId)),
    hiddenConnectionIds: graphState.hiddenConnectionIds.filter((connectionId) =>
      baseConnectionIds.has(connectionId)
    ),
    virtualBlocks,
    virtualConnections: graphState.virtualConnections
      .map((connection) => normalizeCanvasConnection(connection))
      .filter(
        (connection) =>
          allBlockIds.has(connection.fromBlockId) &&
          allBlockIds.has(connection.toBlockId)
      ),
    blockParamOverrides: Object.fromEntries(
      Object.entries(graphState.blockParamOverrides ?? {}).filter(([blockId]) =>
        allBlockIds.has(blockId)
      )
    ),
  };
}

export function createCanvasBlockDefinition(
  draft: CanvasBlockDraft
): CanvasBlockDefinition {
  const trimmedLabel = draft.label.trim() || 'CanvasModule';
  const nodeKind = draft.nodeKind ?? 'library';
  const operationSpec =
    nodeKind === 'operation' && draft.operationKind
      ? getOperationSpec(draft.operationKind)
      : undefined;
  const params = cloneParams(
    draft.canvasParams ??
      draft.params ??
      operationSpec?.params ??
      []
  );

  return {
    ...draft,
    id:
      draft.id ??
      `canvas_${slugify(trimmedLabel)}_${createUniqueSuffix()}`,
    label: trimmedLabel,
    className:
      draft.className ?? operationSpec?.label ?? trimmedLabel,
    nodeKind,
    operationKind: draft.operationKind,
    instanceName: draft.instanceName ?? slugify(trimmedLabel),
    generatable:
      draft.generatable ??
      (nodeKind === 'operation' ? true : false),
    generationKind: draft.generationKind ?? 'single',
    ports: clonePorts(
      draft.ports ?? operationSpec?.ports ?? getDefaultLibraryPorts()
    ),
    params,
    canvasParams: cloneParams(params),
  };
}

export function createCanvasConnection(
  sourceBlockId: string,
  targetBlockId: string,
  sourcePort: string,
  targetPort: string,
  label?: string,
  connectionId?: string
): BlockConnection {
  return {
    id:
      connectionId ??
      `canvas_edge_${slugify(sourceBlockId)}_${slugify(sourcePort)}_${slugify(targetBlockId)}_${slugify(targetPort)}_${createUniqueSuffix()}`,
    fromBlockId: sourceBlockId,
    toBlockId: targetBlockId,
    fromPort: sourcePort,
    toPort: targetPort,
    kind: 'custom',
    origin: 'canvas',
    label: label?.trim() || undefined,
  };
}

function toCanvasBlock(
  block: CanvasBlockDefinition,
  position: CanvasPosition
): Block {
  const normalized = createCanvasBlockDefinition(block);

  return {
    id: normalized.id,
    label: normalized.label,
    className: normalized.className ?? normalized.label,
    category: normalized.category ?? 'custom',
    origin: 'canvas',
    nodeKind: normalized.nodeKind ?? 'library',
    operationKind: normalized.operationKind,
    libraryKey: normalized.libraryKey,
    instanceName: normalized.instanceName ?? slugify(normalized.label),
    generatable: normalized.generatable ?? false,
    generationKind: normalized.generationKind ?? 'single',
    ports: clonePorts(normalized.ports),
    sourceRange: CANVAS_SOURCE_RANGE,
    params: cloneParams(normalized.params ?? normalized.canvasParams ?? []),
    canvasParams: cloneParams(normalized.canvasParams ?? normalized.params ?? []),
    subModules: [],
    forwardFlow: [],
    position,
  };
}

function normalizeCanvasConnection(connection: BlockConnection): BlockConnection {
  return {
    ...connection,
    fromPort: connection.fromPort || 'x',
    toPort: connection.toPort || 'x',
    origin: normalizeOrigin(connection.origin, 'canvas'),
  };
}

function normalizeOrigin(
  value: BlockOrigin | undefined,
  fallback: BlockOrigin
): BlockOrigin {
  return value ?? fallback;
}

function cloneParams(params: BlockParam[]): BlockParam[] {
  return params.map((param) => ({ ...param }));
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
