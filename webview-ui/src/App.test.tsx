import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  Block,
  BlockModel,
  ExtensionToWebviewMessage,
  LibraryRegistry,
} from './types';
import App from './App';
import { getDefaultLibraryPorts } from './operationSpecs';

let lastOnMessage:
  | ((message: ExtensionToWebviewMessage) => void)
  | undefined;
const mockPostMessage = vi.fn();

vi.mock('./hooks/useVSCodeAPI', () => ({
  useVSCodeAPI: (onMessage?: (message: ExtensionToWebviewMessage) => void) => {
    lastOnMessage = onMessage;
    return {
      postMessage: mockPostMessage,
      setState: vi.fn(),
      getState: vi.fn(),
    };
  },
}));

vi.mock('@xyflow/react', async () => {
  const ReactModule = await import('react');
  return {
    ReactFlow: ({
      children,
      nodes,
      edges,
      onNodeDragStop,
      onPaneContextMenu,
      onNodeContextMenu,
      onEdgeContextMenu,
      onConnect,
      onNodesDelete,
      onEdgesDelete,
      onInit,
    }: any) => {
      ReactModule.useEffect(() => {
        onInit?.({
          screenToFlowPosition: ({
            x,
            y,
          }: {
            x: number;
            y: number;
          }) => ({ x: x - 5, y: y - 10 }),
        });
      }, [onInit]);

      return (
        <div data-testid="react-flow">
          <div data-testid="node-count">{nodes?.length ?? 0}</div>
          <div data-testid="edge-count">{edges?.length ?? 0}</div>
          {children}
          <button
            data-testid="pane-context"
            onContextMenu={() =>
              onPaneContextMenu?.({
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
                clientX: 45,
                clientY: 65,
              })
            }
          >
            pane
          </button>
          {nodes?.length ? (
            <>
              <button
                data-testid="drag-node"
                onClick={() =>
                  onNodeDragStop?.({}, { ...nodes[0], position: { x: 111, y: 222 } })
                }
              >
                drag
              </button>
              <button
                data-testid="node-context"
                onContextMenu={() =>
                  onNodeContextMenu?.(
                    {
                      preventDefault: vi.fn(),
                      stopPropagation: vi.fn(),
                      clientX: 100,
                      clientY: 120,
                    },
                    nodes[0]
                  )
                }
              >
                node-menu
              </button>
              <button
                data-testid="connect-nodes"
                onClick={() =>
                  onConnect?.({
                    source: nodes[0].id,
                    target: nodes[1]?.id ?? nodes[0].id,
                  })
                }
              >
                connect
              </button>
              <button
                data-testid="delete-node"
                onClick={() => onNodesDelete?.([nodes[0]])}
              >
                delete-node
              </button>
            </>
          ) : null}
          {edges?.length ? (
            <>
              <button
                data-testid="edge-context"
                onContextMenu={() =>
                  onEdgeContextMenu?.(
                    {
                      preventDefault: vi.fn(),
                      stopPropagation: vi.fn(),
                      clientX: 150,
                      clientY: 160,
                    },
                    edges[0]
                  )
                }
              >
                edge-menu
              </button>
              <button
                data-testid="delete-edge"
                onClick={() => onEdgesDelete?.([edges[0]])}
              >
                delete-edge
              </button>
            </>
          ) : null}
        </div>
      );
    },
    Background: () => <div data-testid="background" />,
    Controls: () => <div data-testid="controls" />,
    MiniMap: () => <div data-testid="minimap" />,
    Panel: ({ children, ...props }: any) => <div {...props}>{children}</div>,
    useNodesState: (initial: any[]) => {
      const [nodes, setNodes] = ReactModule.useState(initial);
      return [nodes, setNodes, vi.fn()];
    },
    useEdgesState: (initial: any[]) => {
      const [edges, setEdges] = ReactModule.useState(initial);
      return [edges, setEdges, vi.fn()];
    },
    BackgroundVariant: { Dots: 'dots' },
    ConnectionMode: { Loose: 'loose' },
    Position: { Left: 'left', Right: 'right' },
  };
});

function makeBlock(overrides: Partial<Block> & Pick<Block, 'id' | 'label' | 'className' | 'category' | 'origin'>): Block {
  return {
    id: overrides.id,
    label: overrides.label,
    className: overrides.className,
    category: overrides.category,
    origin: overrides.origin,
    nodeKind: overrides.nodeKind ?? 'library',
    sourceRange:
      overrides.sourceRange ?? { startLine: 1, endLine: 10, startCol: 0, endCol: 0 },
    instanceName: overrides.instanceName ?? overrides.label.toLowerCase(),
    generatable: overrides.generatable ?? overrides.origin !== 'canvas',
    generationKind: overrides.generationKind ?? 'single',
    ports: overrides.ports ?? getDefaultLibraryPorts(),
    params: overrides.params ?? [],
    canvasParams: overrides.canvasParams,
    subModules: overrides.subModules ?? [],
    forwardFlow: overrides.forwardFlow ?? [],
    position: overrides.position,
    libraryKey: overrides.libraryKey,
  };
}

const emptyModel: BlockModel = {
  version: '1.0',
  sourceFile: 'empty.py',
  diagnostics: [],
  blocks: [],
  connections: [],
};

const populatedModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    makeBlock({
      id: 'transformer_block',
      label: 'TransformerBlock',
      className: 'TransformerBlock',
      category: 'container',
      origin: 'code',
      instanceName: 'transformer_block',
      generatable: true,
      libraryKey: 'transformer_block',
      position: { x: 10, y: 20 },
    }),
    makeBlock({
      id: 'canvas_head',
      label: 'LMHead',
      className: 'LMHead',
      category: 'head',
      origin: 'canvas',
      instanceName: 'lm_head',
      generatable: true,
      libraryKey: 'lm_head',
      position: { x: 300, y: 120 },
    }),
  ],
  connections: [
    {
      id: 'conn_transformer_head',
      fromBlockId: 'transformer_block',
      toBlockId: 'canvas_head',
      fromPort: 'x',
      toPort: 'x',
      kind: 'custom',
      origin: 'canvas',
      label: 'decode',
    },
  ],
};

const libraryRegistry: LibraryRegistry = {
  sourceFile: 'module_library.py',
  importPath: 'samples.module_library',
  diagnostics: [],
  modules: [
    {
      key: 'lm_head',
      label: 'LMHead',
      className: 'LMHead',
      category: 'head',
      generationKind: 'single',
      inputs: getDefaultLibraryPorts().inputs,
      output: getDefaultLibraryPorts().output,
      params: [
        {
          name: 'vocab_size',
          type: 'int',
          defaultValue: '32000',
          required: false,
          valueType: 'number',
        },
      ],
    },
  ],
};

function sendMessage(message: ExtensionToWebviewMessage) {
  act(() => {
    lastOnMessage?.(message);
  });
}

function openControlsIfCollapsed() {
  const toggle = screen.queryByRole('button', { name: 'Show Controls' });
  if (toggle) {
    fireEvent.click(toggle);
  }
}

describe('App', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    lastOnMessage = undefined;
    mockPostMessage.mockReset();
  });

  test('renders empty state when no blocks are present', () => {
    render(<App />);
    sendMessage({ type: 'updateBlocks', payload: emptyModel });

    expect(screen.getByTestId('empty-state')).toBeInTheDocument();
  });

  test('renders the library palette after the registry loads', () => {
    render(<App />);
    sendMessage({
      type: 'libraryRegistryLoaded',
      payload: {
        filePath: 'module_library.py',
        registry: libraryRegistry,
        diagnostics: [],
        rootClassName: 'GeneratedLanguageModel',
      },
    });
    openControlsIfCollapsed();

    expect(screen.getByTestId('library-palette')).toBeInTheDocument();
    expect(screen.getAllByText('LMHead').length).toBeGreaterThan(0);
  });

  test('can toggle between canvas-only mode and controls', () => {
    render(<App />);
    sendMessage({
      type: 'libraryRegistryLoaded',
      payload: {
        filePath: 'module_library.py',
        registry: libraryRegistry,
        diagnostics: [],
        rootClassName: 'GeneratedLanguageModel',
      },
    });

    expect(screen.getByRole('button', { name: 'Show Controls' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show Controls' }));
    expect(screen.getByRole('button', { name: 'Hide Controls' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hide Controls' }));
    expect(screen.getByRole('button', { name: 'Show Controls' })).toBeInTheDocument();
  });

  test('does not duplicate the file chip when source file matches the selected library', () => {
    render(<App />);
    sendMessage({
      type: 'updateBlocks',
      payload: {
        ...populatedModel,
        sourceFile: 'module_library.py',
      },
    });
    sendMessage({
      type: 'libraryRegistryLoaded',
      payload: {
        filePath: 'module_library.py',
        registry: libraryRegistry,
        diagnostics: [],
        rootClassName: 'GeneratedLanguageModel',
      },
    });
    openControlsIfCollapsed();

    expect(screen.queryByText('Source: module_library.py')).not.toBeInTheDocument();
    expect(screen.getAllByText('Library: module_library.py')).toHaveLength(1);
  });

  test('adds a canvas block from the module library palette', () => {
    render(<App />);
    sendMessage({ type: 'updateBlocks', payload: populatedModel });
    sendMessage({
      type: 'libraryRegistryLoaded',
      payload: {
        filePath: 'module_library.py',
        registry: libraryRegistry,
        diagnostics: [],
        rootClassName: 'GeneratedLanguageModel',
      },
    });
    openControlsIfCollapsed();
    mockPostMessage.mockClear();

    fireEvent.click(screen.getAllByText('LMHead')[0]);

    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'createCanvasBlock',
      payload: expect.objectContaining({
        id: expect.stringMatching(/^canvas_lmhead_/),
        label: 'LMHead',
        libraryKey: 'lm_head',
        generatable: true,
      }),
    });
  });

  test('shows library modules in the pane context menu and creates a block at the click position', () => {
    render(<App />);
    sendMessage({ type: 'updateBlocks', payload: populatedModel });
    sendMessage({
      type: 'libraryRegistryLoaded',
      payload: {
        filePath: 'module_library.py',
        registry: libraryRegistry,
        diagnostics: [],
        rootClassName: 'GeneratedLanguageModel',
      },
    });
    mockPostMessage.mockClear();

    fireEvent.contextMenu(screen.getByTestId('pane-context'));

    expect(screen.getByText('Add Module From Library')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /LMHead/i }));

    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'createCanvasBlock',
      payload: expect.objectContaining({
        id: expect.stringMatching(/^canvas_lmhead_/),
        label: 'LMHead',
        className: 'LMHead',
        libraryKey: 'lm_head',
        position: { x: 40, y: 55 },
      }),
    });
  });

  test('keeps the pane context menu free of library actions when no library is loaded', () => {
    render(<App />);
    sendMessage({ type: 'updateBlocks', payload: populatedModel });

    fireEvent.contextMenu(screen.getByTestId('pane-context'));

    expect(screen.queryByText('Add Module From Library')).not.toBeInTheDocument();
    expect(
      screen.getByText('Select a module library to add GPT-2 modules here.')
    ).toBeInTheDocument();
  });

  test('posts layout updates when a node is dragged', () => {
    render(<App />);
    sendMessage({ type: 'updateBlocks', payload: populatedModel });
    mockPostMessage.mockClear();

    fireEvent.click(screen.getByTestId('drag-node'));

    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'updateLayout',
      payload: {
        positions: {
          transformer_block: { x: 111, y: 222 },
          canvas_head: { x: 300, y: 120 },
        },
      },
    });
  });

  test('posts generateCode when clicking Generate Code', () => {
    render(<App />);
    sendMessage({
      type: 'libraryRegistryLoaded',
      payload: {
        filePath: 'module_library.py',
        registry: libraryRegistry,
        diagnostics: [],
        rootClassName: 'GeneratedLanguageModel',
      },
    });
    openControlsIfCollapsed();
    mockPostMessage.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Generate Code' }));

    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'generateCode',
      payload: { rootClassName: 'GeneratedLanguageModel' },
    });
  });

  test('renders code generation issues from the extension', () => {
    render(<App />);
    sendMessage({
      type: 'codegenValidationError',
      payload: {
        message: 'blocked',
        issues: ['The generation graph must have exactly one entry module.'],
      },
    });

    expect(screen.getByTestId('codegen-issues')).toBeInTheDocument();
    expect(
      screen.getByText('The generation graph must have exactly one entry module.')
    ).toBeInTheDocument();
  });
});
