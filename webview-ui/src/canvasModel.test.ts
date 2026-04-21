import { describe, expect, test, vi } from 'vitest';
import type { BlockModel } from './types';
import { getDefaultLibraryPorts } from './operationSpecs';
import {
  applyBlockDelete,
  applyBlockPositionUpdate,
  applyCanvasBlockCreate,
  applyCanvasBlockUpdate,
  applyCanvasConnectionUpsert,
  applyConnectionDelete,
  createCanvasBlock,
  createCanvasBlockId,
  createCanvasConnectionId,
} from './canvasModel';

const baseModel: BlockModel = {
  version: '1.0',
  sourceFile: 'sample.py',
  diagnostics: [],
  blocks: [
    {
      id: 'model',
      label: 'Model',
      className: 'Model',
      category: 'container',
      origin: 'code',
      nodeKind: 'library',
      instanceName: 'model',
      generatable: true,
      generationKind: 'single',
      ports: getDefaultLibraryPorts(),
      sourceRange: { startLine: 1, endLine: 20, startCol: 0, endCol: 0 },
      params: [],
      subModules: [],
      forwardFlow: [],
      position: { x: 10, y: 20 },
    },
    {
      id: 'canvas_probe',
      label: 'CanvasProbe',
      className: 'CanvasProbe',
      category: 'custom',
      origin: 'canvas',
      nodeKind: 'library',
      instanceName: 'canvas_probe',
      generatable: false,
      generationKind: 'single',
      ports: getDefaultLibraryPorts(),
      sourceRange: { startLine: 0, endLine: 0, startCol: 0, endCol: 0 },
      params: [],
      subModules: [],
      forwardFlow: [],
      position: { x: 320, y: 200 },
    },
  ],
  connections: [
    {
      id: 'conn_model_probe',
      fromBlockId: 'model',
      toBlockId: 'canvas_probe',
      fromPort: 'x',
      toPort: 'x',
      kind: 'custom',
      origin: 'canvas',
      label: 'probe',
    },
    {
      id: 'conn_model_self',
      fromBlockId: 'model',
      toBlockId: 'model',
      fromPort: 'x',
      toPort: 'x',
      kind: 'composition',
      origin: 'code',
    },
  ],
};

describe('canvasModel', () => {
  test('creates stable canvas ids from labels', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-17T08:00:00Z'));

    expect(createCanvasBlockId('Review Head')).toMatch(/^canvas_review_head_/);
    expect(createCanvasConnectionId('model', 'x', 'review', 'x')).toMatch(
      /^canvas_edge_model_x_review_x_/
    );

    vi.useRealTimers();
  });

  test('creates canvas blocks with canvas-only metadata', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-17T08:00:00Z'));

    const block = createCanvasBlock({
      label: 'Review Head',
      position: { x: 500, y: 120 },
      category: 'head',
    });

    expect(block).toMatchObject({
      id: expect.stringMatching(/^canvas_review_head_/),
      label: 'Review Head',
      className: 'Review Head',
      category: 'head',
      origin: 'canvas',
      instanceName: 'review_head',
      generatable: false,
      generationKind: 'single',
      position: { x: 500, y: 120 },
    });

    vi.useRealTimers();
  });

  test('applies canvas block create and update', () => {
    const created = applyCanvasBlockCreate(baseModel, {
      id: 'canvas_review_head',
      label: 'Review Head',
      position: { x: 520, y: 100 },
      category: 'head',
    });

    expect(created.blocks.map((block) => block.id)).toContain('canvas_review_head');

    const updated = applyCanvasBlockUpdate(created, {
      blockId: 'canvas_review_head',
      label: 'Review Classifier',
      category: 'head',
      position: { x: 540, y: 140 },
    });

    expect(updated.blocks.find((block) => block.id === 'canvas_review_head')).toMatchObject({
      label: 'Review Classifier',
      className: 'Review Classifier',
      position: { x: 540, y: 140 },
    });
  });

  test('updates canvas connections optimistically and preserves custom ids', () => {
    const nextModel = applyCanvasConnectionUpsert(baseModel, {
      connectionId: 'canvas_edge_model_review',
      sourceBlockId: 'model',
      targetBlockId: 'canvas_probe',
      sourcePort: 'x',
      targetPort: 'x',
      label: 'review',
    });

    expect(nextModel.connections.find((connection) => connection.id === 'canvas_edge_model_review'))
      .toMatchObject({
        fromBlockId: 'model',
        toBlockId: 'canvas_probe',
        origin: 'canvas',
        kind: 'custom',
        label: 'review',
      });
  });

  test('deletes blocks together with adjacent connections', () => {
    const nextModel = applyBlockDelete(baseModel, 'canvas_probe');

    expect(nextModel.blocks.map((block) => block.id)).not.toContain('canvas_probe');
    expect(nextModel.connections.map((connection) => connection.id)).not.toContain(
      'conn_model_probe'
    );
  });

  test('updates block position and removes connections independently', () => {
    const repositioned = applyBlockPositionUpdate(baseModel, 'model', {
      x: 120,
      y: 240,
    });

    expect(repositioned.blocks.find((block) => block.id === 'model')?.position).toEqual({
      x: 120,
      y: 240,
    });

    const withoutConnection = applyConnectionDelete(repositioned, 'conn_model_probe');
    expect(withoutConnection.connections.map((connection) => connection.id)).not.toContain(
      'conn_model_probe'
    );
  });
});
