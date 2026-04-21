import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeTypes,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import BlockNode from './nodes/BlockNodeView';
import { getDefaultLibraryPorts } from './operationSpecs';
import {
  applyBlockDelete,
  applyBlockPositionUpdate,
  applyCanvasBlockCreate,
  applyCanvasBlockUpdate,
  applyCanvasConnectionUpsert,
  applyCanvasParamUpdate,
  applyConnectionDelete,
  createOperationCanvasDraft,
  createLibraryCanvasDraft,
  getNextCanvasPosition,
  listPaletteOperations,
} from './canvasModel';
import { type FlowEdgeData, type FlowNodeData, modelToFlow } from './flow';
import { useVSCodeAPI } from './hooks/useVSCodeAPI';
import type {
  BlockCategory,
  BlockModel,
  BlockOrigin,
  CanvasBlockUpdateDraft,
  CanvasPosition,
  ExtensionToWebviewMessage,
  LibraryModuleSpec,
  LibraryRegistry,
  OperationKind,
  ParseDiagnostic,
  PortSpec,
} from './types';
import { CATEGORY_STYLES } from './types';

const nodeTypes: NodeTypes = {
  blockNode: BlockNode,
};

type ContextMenuState =
  | {
      kind: 'pane';
      x: number;
      y: number;
      flowPosition: CanvasPosition;
    }
  | {
      kind: 'node';
      x: number;
      y: number;
      blockId: string;
      blockLabel: string;
      blockOrigin: BlockOrigin;
    }
  | {
      kind: 'edge';
      x: number;
      y: number;
      edgeId: string;
      edgeLabel?: string;
      edgeOrigin: BlockOrigin;
    }
  | null;

type EditorState =
  | {
      kind: 'edit-block';
      x: number;
      y: number;
      blockId: string;
      label: string;
      category: BlockCategory;
      instanceName: string;
      position?: CanvasPosition;
    }
  | {
      kind: 'edit-edge';
      x: number;
      y: number;
      edgeId: string;
      label: string;
    }
  | null;

type ConnectionCheckResult =
  | {
      ok: true;
      payload: {
        sourceBlockId: string;
        targetBlockId: string;
        sourcePort: string;
        targetPort: string;
      };
    }
  | {
      ok: false;
      issue: string;
    };

function normalizeIncomingModel(model: BlockModel): BlockModel {
  return {
    ...model,
    blocks: model.blocks.map((block) => ({
      ...block,
      nodeKind: block.nodeKind ?? 'library',
      ports: block.ports ?? getDefaultLibraryPorts(),
    })),
    connections: model.connections.map((connection) => ({
      ...connection,
      fromPort: connection.fromPort ?? 'x',
      toPort: connection.toPort ?? 'x',
    })),
  };
}

function normalizeIncomingRegistry(
  registry: LibraryRegistry | null
): LibraryRegistry | null {
  if (!registry) {
    return null;
  }

  return {
    ...registry,
    modules: registry.modules.map((moduleSpec) => ({
      ...moduleSpec,
      inputs: moduleSpec.inputs ?? getDefaultLibraryPorts().inputs,
      output: moduleSpec.output ?? getDefaultLibraryPorts().output,
    })),
  };
}

function getTargetPort(block: BlockModel['blocks'][number], handle: string | null): PortSpec | undefined {
  if (handle) {
    return block.ports.inputs.find((port) => port.name === handle);
  }

  if (block.ports.inputs.length === 1) {
    return block.ports.inputs[0];
  }

  return undefined;
}

function wouldCreateCycle(
  model: BlockModel,
  sourceBlockId: string,
  targetBlockId: string,
  replaceConnectionId?: string
): boolean {
  const adjacency = new Map<string, Set<string>>();
  for (const block of model.blocks) {
    adjacency.set(block.id, new Set());
  }

  for (const connection of model.connections) {
    if (connection.id === replaceConnectionId) {
      continue;
    }
    adjacency.get(connection.fromBlockId)?.add(connection.toBlockId);
  }

  adjacency.get(sourceBlockId)?.add(targetBlockId);
  const queue = [targetBlockId];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const blockId = queue.shift()!;
    if (blockId === sourceBlockId) {
      return true;
    }
    if (visited.has(blockId)) {
      continue;
    }
    visited.add(blockId);
    for (const nextId of adjacency.get(blockId) ?? []) {
      if (!visited.has(nextId)) {
        queue.push(nextId);
      }
    }
  }

  return false;
}

const App: React.FC = () => {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [currentModel, setCurrentModel] = useState<BlockModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceFile, setSourceFile] = useState('');
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  const [editorState, setEditorState] = useState<EditorState>(null);
  const [libraryRegistry, setLibraryRegistry] = useState<LibraryRegistry | null>(null);
  const [libraryFilePath, setLibraryFilePath] = useState('');
  const [libraryDiagnostics, setLibraryDiagnostics] = useState<ParseDiagnostic[]>([]);
  const [rootClassName, setRootClassName] = useState('GeneratedLanguageModel');
  const [codegenIssues, setCodegenIssues] = useState<string[]>([]);
  const [codegenMessage, setCodegenMessage] = useState<string | null>(null);
  const [canvasOnlyMode, setCanvasOnlyMode] = useState(false);
  const autoCollapsedRef = useRef(false);
  const reactFlowRef = useRef<ReactFlowInstance | null>(null);
  const paramChangeRef = useRef<
    (blockId: string, paramName: string, newValue: string) => void
  >(() => undefined);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const closeEditor = useCallback(() => {
    setEditorState(null);
  }, []);

  const operationPalette = useMemo(() => listPaletteOperations(), []);
  const sortedLibraryModules = useMemo(
    () =>
      [...(libraryRegistry?.modules ?? [])].sort((left, right) => {
        const categoryOrder = left.category.localeCompare(right.category);
        if (categoryOrder !== 0) {
          return categoryOrder;
        }
        return left.label.localeCompare(right.label);
      }),
    [libraryRegistry]
  );

  const { postMessage } = useVSCodeAPI(
    useCallback(
      (message: ExtensionToWebviewMessage) => {
        switch (message.type) {
          case 'updateBlocks':
            renderModel(normalizeIncomingModel(message.payload));
            setError(null);
            closeContextMenu();
            closeEditor();
            break;

          case 'parseError':
            setError(message.payload.message);
            setSourceFile(message.payload.file);
            closeContextMenu();
            closeEditor();
            break;

          case 'highlightBlock':
            setNodes((existingNodes) =>
              existingNodes.map((node) => ({
                ...node,
                selected: node.id === message.payload.blockId,
              }))
            );
            break;

          case 'libraryRegistryLoaded':
            setLibraryRegistry(
              normalizeIncomingRegistry(message.payload.registry ?? null)
            );
            setLibraryFilePath(message.payload.filePath ?? '');
            setLibraryDiagnostics(message.payload.diagnostics);
            setRootClassName(message.payload.rootClassName);
            break;

          case 'codegenValidationError':
            setCodegenIssues(message.payload.issues);
            setCodegenMessage(null);
            break;

          case 'codegenCompleted':
            setCodegenIssues([]);
            setCodegenMessage(`Generated code in ${message.payload.filePath}`);
            break;

          case 'themeChanged':
            break;
        }
      },
      [closeContextMenu, closeEditor, setNodes]
    )
  );

  const handleNavigate = useCallback(
    (blockId: string) => {
      postMessage({ type: 'navigateToBlock', payload: { blockId } });
    },
    [postMessage]
  );

  const renderModel = useCallback(
    (model: BlockModel | null) => {
      setCurrentModel(model);

      if (!model) {
        setNodes([]);
        setEdges([]);
        return;
      }

      const { nodes: nextNodes, edges: nextEdges } = modelToFlow(
        model,
        handleNavigate,
        (blockId, paramName, newValue) =>
          paramChangeRef.current(blockId, paramName, newValue)
      );
      setNodes(nextNodes);
      setEdges(nextEdges);
      setSourceFile(model.sourceFile);
    },
    [handleNavigate, setEdges, setNodes]
  );

  const applyLocalModelUpdate = useCallback(
    (updater: (model: BlockModel) => BlockModel) => {
      if (!currentModel) {
        return undefined;
      }

      const nextModel = updater(currentModel);
      renderModel(nextModel);
      return nextModel;
    },
    [currentModel, renderModel]
  );

  const handleParamChange = useCallback(
    (blockId: string, paramName: string, newValue: string) => {
      const block = currentModel?.blocks.find((candidate) => candidate.id === blockId);
      if (!block) {
        return;
      }

      if (block.origin === 'canvas') {
        applyLocalModelUpdate((model) =>
          applyCanvasParamUpdate(model, blockId, paramName, newValue)
        );
        postMessage({
          type: 'updateCanvasParam',
          payload: { blockId, paramName, newValue },
        });
        return;
      }

      postMessage({
        type: 'updateParam',
        payload: { blockId, paramName, newValue },
      });
    },
    [applyLocalModelUpdate, currentModel, postMessage]
  );

  paramChangeRef.current = handleParamChange;

  useEffect(() => {
    postMessage({ type: 'ready' });
  }, [postMessage]);

  useEffect(() => {
    const hasLoadedLibrary = Boolean(
      libraryFilePath && (libraryRegistry?.modules?.length ?? 0) > 0
    );

    if (hasLoadedLibrary && !autoCollapsedRef.current) {
      setCanvasOnlyMode(true);
      autoCollapsedRef.current = true;
    }

    if (!hasLoadedLibrary) {
      autoCollapsedRef.current = false;
      setCanvasOnlyMode(false);
    }
  }, [libraryFilePath, libraryRegistry]);

  useEffect(() => {
    const handleWindowClick = () => {
      closeContextMenu();
      closeEditor();
    };
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeContextMenu();
        closeEditor();
      }
    };

    window.addEventListener('click', handleWindowClick);
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.removeEventListener('click', handleWindowClick);
      window.removeEventListener('keydown', handleWindowKeyDown);
    };
  }, [closeContextMenu, closeEditor]);

  const handleNodeDragStop = useCallback(
    (_event: unknown, draggedNode: Node) => {
      const updatedNodes = nodes.map((node) =>
        node.id === draggedNode.id ? { ...node, position: draggedNode.position } : node
      );

      setNodes(updatedNodes);
      applyLocalModelUpdate((model) =>
        applyBlockPositionUpdate(model, draggedNode.id, draggedNode.position)
      );
      postMessage({
        type: 'updateLayout',
        payload: {
          positions: Object.fromEntries(
            updatedNodes.map((node) => [node.id, node.position])
          ),
        },
      });
    },
    [applyLocalModelUpdate, nodes, postMessage, setNodes]
  );

  const checkConnection = useCallback(
    (
      sourceId: string | null,
      sourceHandle: string | null,
      targetId: string | null,
      targetHandle: string | null,
      replaceConnectionId?: string
    ): ConnectionCheckResult => {
      if (!currentModel || !sourceId || !targetId) {
        return {
          ok: false,
          issue: 'Select both a source port and a target port.',
        };
      }

      if (sourceId === targetId) {
        return {
          ok: false,
          issue: 'A node cannot connect to itself.',
        };
      }

      const sourceBlock = currentModel.blocks.find((block) => block.id === sourceId);
      const targetBlock = currentModel.blocks.find((block) => block.id === targetId);
      if (!sourceBlock || !targetBlock) {
        return {
          ok: false,
          issue: 'The selected connection references a missing node.',
        };
      }

      const sourcePort = sourceBlock.ports.output;
      if (sourceHandle && sourceHandle !== sourcePort.name) {
        return {
          ok: false,
          issue: `Node "${sourceBlock.label}" does not expose source port "${sourceHandle}".`,
        };
      }

      const targetPort = getTargetPort(targetBlock, targetHandle);
      if (!targetPort) {
        return {
          ok: false,
          issue: `Node "${targetBlock.label}" does not expose target port "${targetHandle ?? ''}".`,
        };
      }

      if (sourcePort.kind !== targetPort.kind) {
        return {
          ok: false,
          issue: `Cannot connect ${sourcePort.kind} output "${sourcePort.name}" to ${targetPort.kind} input "${targetPort.name}".`,
        };
      }

      const relevantConnections = currentModel.connections.filter(
        (connection) => connection.id !== replaceConnectionId
      );
      const hasDuplicate = relevantConnections.some(
        (connection) =>
          connection.fromBlockId === sourceId &&
          connection.toBlockId === targetId &&
          connection.fromPort === sourcePort.name &&
          connection.toPort === targetPort.name
      );
      if (hasDuplicate) {
        return {
          ok: false,
          issue: 'That connection already exists on the canvas.',
        };
      }

      if (targetPort.cardinality === 'one') {
        const occupied = relevantConnections.some(
          (connection) =>
            connection.toBlockId === targetId && connection.toPort === targetPort.name
        );
        if (occupied) {
          return {
            ok: false,
            issue: `Port "${targetBlock.label}.${targetPort.name}" already has an incoming edge.`,
          };
        }
      }

      if (wouldCreateCycle(currentModel, sourceId, targetId, replaceConnectionId)) {
        return {
          ok: false,
          issue: 'This connection would create a cycle in the generation graph.',
        };
      }

      return {
        ok: true,
        payload: {
          sourceBlockId: sourceId,
          targetBlockId: targetId,
          sourcePort: sourcePort.name,
          targetPort: targetPort.name,
        },
      };
    },
    [currentModel]
  );

  const isValidConnection = useCallback(
    (connection: Connection | Edge) =>
      checkConnection(
        connection.source,
        connection.sourceHandle ?? null,
        connection.target,
        connection.targetHandle ?? null
      ).ok,
    [checkConnection]
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      const checked = checkConnection(
        connection.source,
        connection.sourceHandle,
        connection.target,
        connection.targetHandle
      );
      if (!checked.ok) {
        setCodegenIssues([checked.issue]);
        return;
      }

      applyLocalModelUpdate((model) =>
        applyCanvasConnectionUpsert(model, checked.payload)
      );
      postMessage({
        type: 'upsertCanvasConnection',
        payload: checked.payload,
      });
      setCodegenIssues([]);
      closeContextMenu();
    },
    [applyLocalModelUpdate, checkConnection, closeContextMenu, postMessage]
  );

  const handleReconnect = useCallback(
    (edge: Edge, connection: Connection) => {
      const checked = checkConnection(
        connection.source,
        connection.sourceHandle,
        connection.target,
        connection.targetHandle,
        edge.id
      );
      if (!checked.ok) {
        setCodegenIssues([checked.issue]);
        return;
      }

      const payload = {
        connectionId: edge.id,
        replaceConnectionId: edge.id,
        ...checked.payload,
        label: typeof edge.label === 'string' ? edge.label : undefined,
      };

      applyLocalModelUpdate((model) => applyCanvasConnectionUpsert(model, payload));
      postMessage({
        type: 'upsertCanvasConnection',
        payload,
      });
      setCodegenIssues([]);
      closeContextMenu();
    },
    [applyLocalModelUpdate, checkConnection, closeContextMenu, postMessage]
  );

  const handlePaneContextMenu = useCallback(
    (event: MouseEvent | React.MouseEvent<Element, MouseEvent>) => {
      event.preventDefault();
      event.stopPropagation();

      closeEditor();
      const flowPosition =
        reactFlowRef.current?.screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        }) ?? getNextCanvasPosition(currentModel);
      setContextMenu({
        kind: 'pane',
        x: event.clientX,
        y: event.clientY,
        flowPosition,
      });
    },
    [closeEditor, currentModel]
  );

  const handleNodeContextMenu = useCallback(
    (event: MouseEvent | React.MouseEvent<Element, MouseEvent>, node: Node) => {
      event.preventDefault();
      event.stopPropagation();

      closeEditor();
      const block = (node.data as FlowNodeData).block;
      setContextMenu({
        kind: 'node',
        x: event.clientX,
        y: event.clientY,
        blockId: node.id,
        blockLabel: block.label,
        blockOrigin: block.origin,
      });
    },
    [closeEditor]
  );

  const handleEdgeContextMenu = useCallback(
    (event: MouseEvent | React.MouseEvent<Element, MouseEvent>, edge: Edge) => {
      event.preventDefault();
      event.stopPropagation();

      closeEditor();
      const connection = (edge.data as FlowEdgeData | undefined)?.connection;
      setContextMenu({
        kind: 'edge',
        x: event.clientX,
        y: event.clientY,
        edgeId: edge.id,
        edgeLabel:
          typeof edge.label === 'string' ? edge.label : connection?.label,
        edgeOrigin: connection?.origin ?? 'canvas',
      });
    },
    [closeEditor]
  );

  const openCanvasBlockEditor = useCallback(() => {
    if (!contextMenu || contextMenu.kind !== 'node' || !currentModel) {
      return;
    }

    const block = currentModel.blocks.find(
      (candidate) => candidate.id === contextMenu.blockId
    );
    if (!block || block.origin !== 'canvas') {
      closeContextMenu();
      return;
    }

    setEditorState({
      kind: 'edit-block',
      x: contextMenu.x,
      y: contextMenu.y,
      blockId: block.id,
      label: block.label,
      category: block.category,
      instanceName: block.instanceName,
      position: block.position,
    });
    closeContextMenu();
  }, [closeContextMenu, contextMenu, currentModel]);

  const openConnectionEditor = useCallback(() => {
    if (!contextMenu || contextMenu.kind !== 'edge') {
      return;
    }

    setEditorState({
      kind: 'edit-edge',
      x: contextMenu.x,
      y: contextMenu.y,
      edgeId: contextMenu.edgeId,
      label: contextMenu.edgeLabel ?? '',
    });
    closeContextMenu();
  }, [closeContextMenu, contextMenu]);

  const handleDeleteModule = useCallback(() => {
    if (!contextMenu || contextMenu.kind !== 'node') {
      return;
    }

    applyLocalModelUpdate((model) => applyBlockDelete(model, contextMenu.blockId));
    postMessage({
      type: 'deleteCanvasBlock',
      payload: { blockId: contextMenu.blockId },
    });
    closeContextMenu();
  }, [applyLocalModelUpdate, closeContextMenu, contextMenu, postMessage]);

  const handleDeleteConnection = useCallback(() => {
    if (!contextMenu || contextMenu.kind !== 'edge') {
      return;
    }

    applyLocalModelUpdate((model) =>
      applyConnectionDelete(model, contextMenu.edgeId)
    );
    postMessage({
      type: 'deleteCanvasConnection',
      payload: { connectionId: contextMenu.edgeId },
    });
    closeContextMenu();
  }, [applyLocalModelUpdate, closeContextMenu, contextMenu, postMessage]);

  const handleResetCanvasState = useCallback(() => {
    postMessage({ type: 'resetCanvasState' });
    closeContextMenu();
    closeEditor();
  }, [closeContextMenu, closeEditor, postMessage]);

  const handleDeletedNodes = useCallback(
    (deletedNodes: Node[]) => {
      if (deletedNodes.length === 0) {
        return;
      }

      deletedNodes.forEach((node) => {
        postMessage({
          type: 'deleteCanvasBlock',
          payload: { blockId: node.id },
        });
      });
      applyLocalModelUpdate((model) =>
        deletedNodes.reduce(
          (nextModel, node) => applyBlockDelete(nextModel, node.id),
          model
        )
      );
    },
    [applyLocalModelUpdate, postMessage]
  );

  const handleDeletedEdges = useCallback(
    (deletedEdges: Edge[]) => {
      if (deletedEdges.length === 0) {
        return;
      }

      deletedEdges.forEach((edge) => {
        postMessage({
          type: 'deleteCanvasConnection',
          payload: { connectionId: edge.id },
        });
      });
      applyLocalModelUpdate((model) =>
        deletedEdges.reduce(
          (nextModel, edge) => applyConnectionDelete(nextModel, edge.id),
          model
        )
      );
    },
    [applyLocalModelUpdate, postMessage]
  );

  const handleEditorLabelChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const nextValue = event.target.value;
      setEditorState((prevState) =>
        prevState ? { ...prevState, label: nextValue } : prevState
      );
    },
    []
  );

  const handleEditorInstanceNameChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const nextValue = event.target.value;
      setEditorState((prevState) =>
        prevState && prevState.kind === 'edit-block'
          ? { ...prevState, instanceName: nextValue }
          : prevState
      );
    },
    []
  );

  const handleEditorCategoryChange = useCallback(
    (event: React.ChangeEvent<HTMLSelectElement>) => {
      const nextCategory = event.target.value as BlockCategory;
      setEditorState((prevState) =>
        prevState && prevState.kind === 'edit-block'
          ? { ...prevState, category: nextCategory }
          : prevState
      );
    },
    []
  );

  const handleEditorSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (!editorState) {
        return;
      }

      if (editorState.kind === 'edit-block') {
        const payload: CanvasBlockUpdateDraft = {
          blockId: editorState.blockId,
          label: editorState.label.trim() || 'CanvasModule',
          category: editorState.category,
          position: editorState.position,
          instanceName: editorState.instanceName.trim() || editorState.instanceName,
        };

        applyLocalModelUpdate((model) => applyCanvasBlockUpdate(model, payload));
        postMessage({
          type: 'updateCanvasBlock',
          payload,
        });
        closeEditor();
        return;
      }

      const targetEdge = edges.find((edge) => edge.id === editorState.edgeId);
      if (!targetEdge?.source || !targetEdge.target) {
        closeEditor();
        return;
      }

      const payload = {
        connectionId: editorState.edgeId,
        replaceConnectionId: editorState.edgeId,
        sourceBlockId: targetEdge.source,
        targetBlockId: targetEdge.target,
        sourcePort: targetEdge.sourceHandle ?? 'x',
        targetPort: targetEdge.targetHandle ?? 'x',
        label: editorState.label,
      };

      applyLocalModelUpdate((model) => applyCanvasConnectionUpsert(model, payload));
      postMessage({
        type: 'upsertCanvasConnection',
        payload,
      });
      closeEditor();
    },
    [applyLocalModelUpdate, closeEditor, editorState, edges, postMessage]
  );

  const handleSelectLibraryFile = useCallback(() => {
    postMessage({ type: 'selectLibraryFile' });
  }, [postMessage]);

  const handleRootClassNameChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const nextValue = event.target.value;
      setRootClassName(nextValue);
      postMessage({
        type: 'updateRootClassName',
        payload: { rootClassName: nextValue },
      });
    },
    [postMessage]
  );

  const handleGenerateCode = useCallback(() => {
    setCodegenMessage(null);
    postMessage({
      type: 'generateCode',
      payload: { rootClassName },
    });
  }, [postMessage, rootClassName]);

  const handleAddModule = useCallback(
    (moduleSpec: LibraryModuleSpec, position?: CanvasPosition) => {
      const nextPosition = position ?? getNextCanvasPosition(currentModel);
      const payload = createLibraryCanvasDraft(moduleSpec, nextPosition);

      applyLocalModelUpdate((model) => applyCanvasBlockCreate(model, payload));
      postMessage({
        type: 'createCanvasBlock',
        payload,
      });
      closeContextMenu();
      closeEditor();
    },
    [applyLocalModelUpdate, closeContextMenu, closeEditor, currentModel, postMessage]
  );

  const handleAddOperation = useCallback(
    (operationKind: OperationKind) => {
      const position = getNextCanvasPosition(currentModel);
      const payload = createOperationCanvasDraft(operationKind, position);

      applyLocalModelUpdate((model) => applyCanvasBlockCreate(model, payload));
      postMessage({
        type: 'createCanvasBlock',
        payload,
      });
      closeContextMenu();
      closeEditor();
    },
    [applyLocalModelUpdate, closeContextMenu, closeEditor, currentModel, postMessage]
  );

  const stats = useMemo(() => {
    if (!currentModel) {
      return null;
    }

    return {
      blockCount: currentModel.blocks.length,
      generatableCount: currentModel.blocks.filter((block) => block.generatable).length,
      diagnosticCount: currentModel.diagnostics.length,
      connectionCount: currentModel.connections.length,
    };
  }, [currentModel]);

  const diagnostics = currentModel?.diagnostics ?? [];
  const nongeneratableBlocks =
    currentModel?.blocks.filter(
      (block) => !block.generatable && block.origin === 'canvas'
    ) ?? [];
  const sourceFileName = sourceFile ? sourceFile.split(/[/\\]/).pop() ?? sourceFile : '';
  const libraryFileName = libraryFilePath
    ? libraryFilePath.split(/[/\\]/).pop() ?? libraryFilePath
    : '';
  const shouldShowSourceFile = Boolean(
    sourceFileName && sourceFile !== libraryFilePath
  );

  return (
    <div className="app">
      {!canvasOnlyMode ? (
      <div className="app__toolbar">
        <div className="app__toolbar-left">
          <span className="app__logo">Block Viewer</span>
          {shouldShowSourceFile ? (
            <span className="app__filename">
              Source: {sourceFileName}
            </span>
          ) : null}
          <button
            className="app__toolbar-button app__toolbar-button--subtle"
            onClick={handleSelectLibraryFile}
            type="button"
          >
            {libraryFilePath ? 'Change Library File' : 'Select Library File'}
          </button>
          {libraryFilePath ? (
            <span className="app__toolbar-chip" title={libraryFilePath}>
              Library: {libraryFileName}
            </span>
          ) : (
            <span className="app__toolbar-chip app__toolbar-chip--warning">
              No module library
            </span>
          )}
        </div>

        <div className="app__toolbar-right">
          {stats ? (
            <>
              <span className="app__stat">
                <span className="app__stat-value">{stats.blockCount}</span> Blocks
              </span>
              <span className="app__stat">
                <span className="app__stat-value">{stats.connectionCount}</span> Edges
              </span>
              <span className="app__stat">
                <span className="app__stat-value">{stats.generatableCount}</span> Generatable
              </span>
              <span className="app__stat">
                <span className="app__stat-value">{stats.diagnosticCount}</span> Diagnostics
              </span>
            </>
          ) : null}

          <label className="app__toolbar-field">
            <span className="app__toolbar-field-label">Root Class</span>
            <input
              className="app__toolbar-input"
              value={rootClassName}
              onChange={handleRootClassNameChange}
            />
          </label>

          <button
            className="app__toolbar-button app__toolbar-button--primary"
            onClick={handleGenerateCode}
            type="button"
          >
            Generate Code
          </button>
          <button
            className="app__toolbar-button"
            onClick={handleResetCanvasState}
            type="button"
          >
            Reset Canvas
          </button>
          <button
            className="app__toolbar-button"
            onClick={() => setCanvasOnlyMode(true)}
            type="button"
          >
            Hide Controls
          </button>
        </div>
      </div>
      ) : null}

      <div className={`app__body ${canvasOnlyMode ? 'app__body--canvas-only' : ''}`}>
        {!canvasOnlyMode ? (
        <aside className="app__sidebar">
          <section className="app__sidebar-section">
            <div className="app__section-header">
              <div>
                <div className="app__section-title">Library Modules</div>
                <div className="app__section-subtitle">
                  Add modules from the selected Python registry file.
                </div>
              </div>
              <button
                type="button"
                className="app__sidebar-button"
                onClick={handleSelectLibraryFile}
              >
                Browse
              </button>
            </div>

                {sortedLibraryModules.length ? (
              <div className="app__palette-list" data-testid="library-palette">
                {sortedLibraryModules.map((moduleSpec) => (
                  <button
                    key={moduleSpec.key}
                    type="button"
                    className="app__palette-item"
                    onClick={() => handleAddModule(moduleSpec)}
                  >
                    <span
                      className="app__palette-icon"
                      style={{
                        background: CATEGORY_STYLES[moduleSpec.category].gradient,
                      }}
                    >
                      {CATEGORY_STYLES[moduleSpec.category].icon}
                    </span>
                    <span className="app__palette-main">
                      <span className="app__palette-title">{moduleSpec.label}</span>
                      <span className="app__palette-meta">
                        {moduleSpec.className}
                        {moduleSpec.generationKind === 'repeatable'
                          ? ' · repeatable'
                          : ''}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="app__sidebar-empty">
                Select a module library file that defines <code>BLOCK_LIBRARY</code>.
              </div>
            )}
          </section>

          <section className="app__sidebar-section">
            <div className="app__section-header">
              <div>
                <div className="app__section-title">Operations</div>
                <div className="app__section-subtitle">
                  Branch merge and mask utilities for DAG generation.
                </div>
              </div>
            </div>
            <div className="app__palette-list" data-testid="operation-palette">
              {operationPalette.map((operationSpec) => (
                <button
                  key={operationSpec.kind}
                  type="button"
                  className="app__palette-item"
                  onClick={() => handleAddOperation(operationSpec.kind)}
                >
                  <span
                    className="app__palette-icon"
                    style={{
                      background: CATEGORY_STYLES[operationSpec.category].gradient,
                    }}
                  >
                    {CATEGORY_STYLES[operationSpec.category].icon}
                  </span>
                  <span className="app__palette-main">
                    <span className="app__palette-title">{operationSpec.label}</span>
                    <span className="app__palette-meta">
                      {operationSpec.kind.replace(/_/g, ' ')}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="app__sidebar-section">
            <div className="app__section-title">Generation Status</div>
            {nongeneratableBlocks.length > 0 ? (
              <div className="app__issue-list">
                {nongeneratableBlocks.map((block) => (
                  <div key={block.id} className="app__issue-item">
                    Remove or replace nongeneratable canvas block "{block.label}".
                  </div>
                ))}
              </div>
            ) : null}
            {codegenIssues.length > 0 ? (
              <div className="app__issue-list" data-testid="codegen-issues">
                {codegenIssues.map((issue, index) => (
                  <div key={`${issue}-${index}`} className="app__issue-item">
                    {issue}
                  </div>
                ))}
              </div>
            ) : codegenMessage ? (
              <div className="app__success-message">{codegenMessage}</div>
            ) : (
              <div className="app__sidebar-empty">
                Build an acyclic DAG with explicit merge nodes, then click <code>Generate Code</code>.
              </div>
            )}
          </section>

          <section className="app__sidebar-section">
            <div className="app__section-title">Diagnostics</div>
            {libraryDiagnostics.length > 0 ? (
              <div className="app__issue-list">
                {libraryDiagnostics.map((diagnostic) => (
                  <div
                    key={`${diagnostic.code}-${diagnostic.message}-${diagnostic.range.startLine}`}
                    className="app__issue-item"
                  >
                    {diagnostic.message}
                  </div>
                ))}
              </div>
            ) : diagnostics.length > 0 ? (
              <div className="app__issue-list">
                {diagnostics.slice(0, 8).map((diagnostic) => (
                  <div
                    key={`${diagnostic.code}-${diagnostic.message}-${diagnostic.range.startLine}`}
                    className="app__issue-item"
                  >
                    L{diagnostic.range.startLine}: {diagnostic.message}
                  </div>
                ))}
              </div>
            ) : (
              <div className="app__sidebar-empty">No diagnostics.</div>
            )}
          </section>
        </aside>
        ) : null}

        <div className="app__canvas">
          {canvasOnlyMode ? (
            <div className="app__floating-controls">
              <button
                type="button"
                className="app__floating-button"
                onClick={() => setCanvasOnlyMode(false)}
              >
                Show Controls
              </button>
            </div>
          ) : null}

          <ReactFlow
            nodes={nodes}
            edges={edges}
            onInit={(instance) => {
              reactFlowRef.current = instance;
            }}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodesDelete={handleDeletedNodes}
            onEdgesDelete={handleDeletedEdges}
            onConnect={handleConnect}
            onReconnect={handleReconnect}
            onNodeDragStop={handleNodeDragStop}
            onPaneClick={() => {
              closeContextMenu();
              closeEditor();
            }}
            onPaneContextMenu={handlePaneContextMenu}
            onNodeContextMenu={handleNodeContextMenu}
            onEdgeContextMenu={handleEdgeContextMenu}
            isValidConnection={isValidConnection}
            nodeTypes={nodeTypes}
            connectionMode={ConnectionMode.Loose}
            fitView
            fitViewOptions={{ padding: 0.18 }}
            proOptions={{ hideAttribution: true }}
            defaultEdgeOptions={{ type: 'smoothstep' }}
            edgesReconnectable
            deleteKeyCode={['Backspace', 'Delete']}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1}
              color="rgba(255, 255, 255, 0.05)"
            />
            <Controls showInteractive={false} className="app__controls" />
            <MiniMap
              nodeStrokeWidth={3}
              nodeColor={(node: Node) => {
                const block = (
                  node.data as { block?: { category?: keyof typeof CATEGORY_STYLES } }
                )?.block;
                if (block?.category) {
                  return CATEGORY_STYLES[block.category].color;
                }
                return '#6b7280';
              }}
              maskColor="rgba(0, 0, 0, 0.6)"
              className="app__minimap"
            />
            <Panel position="bottom-center" className="app__hint">
              Add library modules and operation nodes from the left palette. Drag
              nodes to rearrange them, edit parameters inline, and merge branches
              explicitly with ResidualAdd or Concat.
            </Panel>
          </ReactFlow>

          {error ? (
            <div className="app__status-card app__status-card--error" data-testid="parse-error">
              <div className="app__error-title">Parse Error</div>
              <div className="app__error-message">{error}</div>
            </div>
          ) : nodes.length === 0 ? (
            <div className="app__status-card" data-testid="empty-state">
              <div className="app__empty-title">No Blocks Detected</div>
              <div className="app__empty-message">
                Open a Python file with <code>nn.Module</code> classes, then use the
                library palette to add or replace modules on the canvas.
              </div>
            </div>
          ) : null}

          {contextMenu ? (
            <div
              className="app__context-menu"
              data-testid="context-menu"
              style={{ left: contextMenu.x, top: contextMenu.y }}
              onClick={(event) => event.stopPropagation()}
            >
              {contextMenu.kind === 'pane' ? (
                <>
                  <button
                    type="button"
                    className="app__context-item"
                    onClick={handleSelectLibraryFile}
                  >
                    Select Module Library
                  </button>
                  {sortedLibraryModules.length > 0 ? (
                    <>
                      <div className="app__context-title">
                        Add Module From Library
                      </div>
                      {sortedLibraryModules.map((moduleSpec) => (
                        <button
                          key={`context-${moduleSpec.key}`}
                          type="button"
                          className="app__context-item"
                          onClick={() =>
                            handleAddModule(moduleSpec, contextMenu.flowPosition)
                          }
                        >
                          <span className="app__context-item-main">
                            {moduleSpec.label}
                          </span>
                          <span className="app__context-item-meta">
                            {moduleSpec.className}
                          </span>
                        </button>
                      ))}
                    </>
                  ) : (
                    <div className="app__context-note">
                      Select a module library to add GPT-2 modules here.
                    </div>
                  )}
                  <button
                    type="button"
                    className="app__context-item"
                    onClick={handleResetCanvasState}
                  >
                    Reset Canvas Edits
                  </button>
                </>
              ) : null}

              {contextMenu.kind === 'node' ? (
                <>
                  <div className="app__context-title">{contextMenu.blockLabel}</div>
                  {contextMenu.blockOrigin === 'canvas' ? (
                    <button
                      type="button"
                      className="app__context-item"
                      onClick={openCanvasBlockEditor}
                    >
                      Edit Canvas Module
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="app__context-item app__context-item--danger"
                    onClick={handleDeleteModule}
                  >
                    {contextMenu.blockOrigin === 'canvas'
                      ? 'Delete Canvas Module'
                      : 'Hide Source Module'}
                  </button>
                </>
              ) : null}

              {contextMenu.kind === 'edge' ? (
                <>
                  <div className="app__context-title">
                    {contextMenu.edgeOrigin === 'canvas'
                      ? 'Canvas Connection'
                      : 'Source Connection'}
                  </div>
                  <button
                    type="button"
                    className="app__context-item"
                    onClick={openConnectionEditor}
                  >
                    Edit Connection Label
                  </button>
                  <button
                    type="button"
                    className="app__context-item app__context-item--danger"
                    onClick={handleDeleteConnection}
                  >
                    {contextMenu.edgeOrigin === 'canvas'
                      ? 'Delete Canvas Connection'
                      : 'Hide Source Connection'}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}

          {editorState ? (
            <div
              className="app__editor"
              data-testid="canvas-editor"
              style={{ left: editorState.x, top: editorState.y }}
              onClick={(event) => event.stopPropagation()}
            >
              <form className="app__editor-form" onSubmit={handleEditorSubmit}>
                <div className="app__editor-title">
                  {editorState.kind === 'edit-block'
                    ? 'Edit Canvas Module'
                    : 'Edit Connection'}
                </div>
                <label className="app__editor-field">
                  <span className="app__editor-label">
                    {editorState.kind === 'edit-edge'
                      ? 'Connection label'
                      : 'Module name'}
                  </span>
                  <input
                    autoFocus
                    className="app__editor-input"
                    value={editorState.label}
                    onChange={handleEditorLabelChange}
                    placeholder={
                      editorState.kind === 'edit-edge'
                        ? 'Optional label'
                        : 'CanvasModule'
                    }
                  />
                </label>

                {editorState.kind === 'edit-block' ? (
                  <>
                    <label className="app__editor-field">
                      <span className="app__editor-label">Instance name</span>
                      <input
                        className="app__editor-input"
                        value={editorState.instanceName}
                        onChange={handleEditorInstanceNameChange}
                        placeholder="transformer_block"
                      />
                    </label>
                    <label className="app__editor-field">
                      <span className="app__editor-label">Category</span>
                      <select
                        className="app__editor-select"
                        value={editorState.category}
                        onChange={handleEditorCategoryChange}
                      >
                        {Object.keys(CATEGORY_STYLES).map((category) => (
                          <option key={category} value={category}>
                            {category}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                ) : null}

                <div className="app__editor-actions">
                  <button
                    type="button"
                    className="app__editor-button app__editor-button--ghost"
                    onClick={closeEditor}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="app__editor-button app__editor-button--primary"
                  >
                    Apply
                  </button>
                </div>
              </form>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default App;
