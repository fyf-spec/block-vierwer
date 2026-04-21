import { describe, expect, test } from 'vitest';
import {
  createCanvasBlockDefinition,
  createCanvasConnection,
  createEmptyCanvasGraphState,
  mergeCanvasGraphState,
  pruneCanvasGraphState,
} from '../../src/canvas/graphState';
import { getDefaultLibraryPorts } from '../../src/graph/operationSpecs';
import type { BlockModel } from '../../src/parser/types';

const baseModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    {
      id: 'stem',
      label: 'InputStem',
      className: 'InputStem',
      category: 'custom',
      origin: 'code',
      nodeKind: 'library',
      instanceName: 'input_stem',
      generatable: false,
      generationKind: 'single',
      ports: getDefaultLibraryPorts(),
      sourceRange: { startLine: 1, endLine: 10, startCol: 0, endCol: 0 },
      params: [],
      subModules: [],
      forwardFlow: [],
    },
    {
      id: 'model',
      label: 'TinyLanguageModel',
      className: 'TinyLanguageModel',
      category: 'container',
      origin: 'code',
      nodeKind: 'library',
      instanceName: 'tiny_language_model',
      generatable: false,
      generationKind: 'single',
      ports: getDefaultLibraryPorts(),
      sourceRange: { startLine: 12, endLine: 40, startCol: 0, endCol: 0 },
      params: [],
      subModules: [],
      forwardFlow: [],
    },
  ],
  connections: [
    {
      id: 'conn_model_stem',
      fromBlockId: 'model',
      toBlockId: 'stem',
      fromPort: 'x',
      toPort: 'x',
      kind: 'composition',
      origin: 'code',
      label: 'stem',
    },
  ],
};

describe('graphState', () => {
  test('merges code blocks with canvas-only edits and respects hidden code items', () => {
    const canvasBlock = createCanvasBlockDefinition({
      label: 'ReviewHead',
      position: { x: 600, y: 180 },
    });
    const canvasConnection = createCanvasConnection('model', canvasBlock.id, 'x', 'x', 'review');
    const graphState = {
      hiddenBlockIds: ['stem'],
      hiddenConnectionIds: ['conn_model_stem'],
      virtualBlocks: [canvasBlock],
      virtualConnections: [canvasConnection],
      blockParamOverrides: {},
    };

    const merged = mergeCanvasGraphState(baseModel, graphState, {
      model: { x: 80, y: 120 },
      [canvasBlock.id]: { x: 620, y: 200 },
    });

    expect(merged.blocks.map((block) => block.id)).toEqual(['model', canvasBlock.id]);
    expect(merged.blocks.find((block) => block.id === 'model')?.position).toEqual({
      x: 80,
      y: 120,
    });
    expect(
      merged.blocks.find((block) => block.id === canvasBlock.id)?.origin
    ).toBe('canvas');
    expect(merged.connections).toEqual([
      expect.objectContaining({
        id: canvasConnection.id,
        fromBlockId: 'model',
        toBlockId: canvasBlock.id,
        origin: 'canvas',
        kind: 'custom',
      }),
    ]);
  });

  test('prunes stale hidden ids and broken canvas connections', () => {
    const graphState = {
      hiddenBlockIds: ['missing-block', 'model'],
      hiddenConnectionIds: ['missing-connection', 'conn_model_stem'],
      virtualBlocks: [
        createCanvasBlockDefinition({
          label: 'Aux',
          position: { x: 100, y: 100 },
        }),
      ],
      virtualConnections: [
        createCanvasConnection('missing-block', 'model', 'x', 'x', 'bad'),
        createCanvasConnection('model', 'stem', 'x', 'x', 'ok'),
      ],
      blockParamOverrides: {},
    };

    const pruned = pruneCanvasGraphState(graphState, baseModel);

    expect(pruned.hiddenBlockIds).toEqual(['model']);
    expect(pruned.hiddenConnectionIds).toEqual(['conn_model_stem']);
    expect(pruned.virtualConnections).toEqual([
      expect.objectContaining({
        fromBlockId: 'model',
        toBlockId: 'stem',
      }),
    ]);
  });

  test('creates empty graph state and trims canvas block labels', () => {
    const emptyState = createEmptyCanvasGraphState();
    const block = createCanvasBlockDefinition({
      label: '  Canvas Audit  ',
      position: { x: 10, y: 20 },
    });

    expect(emptyState).toEqual({
      hiddenBlockIds: [],
      hiddenConnectionIds: [],
      virtualBlocks: [],
      virtualConnections: [],
      blockParamOverrides: {},
    });
    expect(block.label).toBe('Canvas Audit');
    expect(block.id).toMatch(/^canvas_canvas_audit_/);
  });
});
