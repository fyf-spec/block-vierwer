import { Position, type Edge, type Node } from '@xyflow/react';
import { getDefaultLibraryPorts } from './operationSpecs';
import type { Block, BlockConnection, BlockModel } from './types';

export interface FlowNodeData extends Record<string, unknown> {
  block: Block;
  diagnosticCount?: number;
  onNavigate?: (blockId: string) => void;
  onParamChange?: (blockId: string, paramName: string, newValue: string) => void;
}

export interface FlowEdgeData extends Record<string, unknown> {
  connection: BlockConnection;
}

const START_X = 80;
const START_Y = 80;
const COLUMN_WIDTH = 420;
const ROW_HEIGHT = 280;
const COMPONENT_GAP = 220;

export function autoLayout(
  blocks: Block[],
  connections: BlockModel['connections'] = []
): { x: number; y: number }[] {
  if (blocks.length === 0) {
    return [];
  }

  if (connections.length === 0) {
    return blocks.map((_, index) => ({
      x: START_X,
      y: START_Y + index * ROW_HEIGHT,
    }));
  }

  const order = new Map(blocks.map((block, index) => [block.id, index]));
  const blockIds = new Set(blocks.map((block) => block.id));
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, number>();
  const undirected = new Map<string, Set<string>>();

  for (const block of blocks) {
    outgoing.set(block.id, new Set());
    incoming.set(block.id, 0);
    undirected.set(block.id, new Set());
  }

  for (const connection of connections) {
    if (
      !blockIds.has(connection.fromBlockId) ||
      !blockIds.has(connection.toBlockId) ||
      connection.fromBlockId === connection.toBlockId
    ) {
      continue;
    }

    outgoing.get(connection.fromBlockId)?.add(connection.toBlockId);
    incoming.set(
      connection.toBlockId,
      (incoming.get(connection.toBlockId) ?? 0) + 1
    );
    undirected.get(connection.fromBlockId)?.add(connection.toBlockId);
    undirected.get(connection.toBlockId)?.add(connection.fromBlockId);
  }

  const visited = new Set<string>();
  const positions = new Map<string, { x: number; y: number }>();
  let componentTop = START_Y;

  for (const block of blocks) {
    if (visited.has(block.id)) {
      continue;
    }

    const component: string[] = [];
    const queue = [block.id];
    visited.add(block.id);

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      component.push(currentId);

      const neighbors = Array.from(undirected.get(currentId) ?? []).sort(
        (left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0)
      );

      for (const neighbor of neighbors) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }

    const componentConnections = connections.filter(
      (connection) =>
        component.includes(connection.fromBlockId) &&
        component.includes(connection.toBlockId) &&
        connection.fromBlockId !== connection.toBlockId
    );

    if (componentConnections.length === 0) {
      const orderedComponent = component.sort(
        (left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0)
      );
      orderedComponent.forEach((blockId, index) => {
        positions.set(blockId, {
          x: START_X,
          y: componentTop + index * ROW_HEIGHT,
        });
      });
      componentTop += orderedComponent.length * ROW_HEIGHT + COMPONENT_GAP;
      continue;
    }

    const componentIncoming = new Map(component.map((id) => [id, 0]));
    for (const connection of componentConnections) {
      componentIncoming.set(
        connection.toBlockId,
        (componentIncoming.get(connection.toBlockId) ?? 0) + 1
      );
    }

    const roots = component
      .filter((id) => (componentIncoming.get(id) ?? 0) === 0)
      .sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
    const seedIds =
      roots.length > 0
        ? roots
        : component
            .slice()
            .sort((left, right) => {
              const incomingDiff =
                (componentIncoming.get(left) ?? 0) -
                (componentIncoming.get(right) ?? 0);
              if (incomingDiff !== 0) {
                return incomingDiff;
              }
              return (order.get(left) ?? 0) - (order.get(right) ?? 0);
            })
            .slice(0, 1);

    const layers = new Map<string, number>(
      component.map((id) => [id, Number.NEGATIVE_INFINITY])
    );
    const traversalQueue = [...seedIds];
    for (const rootId of seedIds) {
      layers.set(rootId, 0);
    }

    while (traversalQueue.length > 0) {
      const currentId = traversalQueue.shift()!;
      const currentLayer = layers.get(currentId) ?? 0;
      const targets = Array.from(outgoing.get(currentId) ?? []).sort(
        (left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0)
      );

      for (const targetId of targets) {
        if (!componentIncoming.has(targetId)) {
          continue;
        }

        const nextLayer = currentLayer + 1;
        if (nextLayer > (layers.get(targetId) ?? Number.NEGATIVE_INFINITY)) {
          layers.set(targetId, nextLayer);
          traversalQueue.push(targetId);
        }
      }
    }

    for (const componentId of component) {
      if (!Number.isFinite(layers.get(componentId))) {
        layers.set(componentId, 0);
      }
    }

    const layerMap = new Map<number, string[]>();
    for (const componentId of component) {
      const layer = layers.get(componentId) ?? 0;
      const layerItems = layerMap.get(layer) ?? [];
      layerItems.push(componentId);
      layerMap.set(layer, layerItems);
    }

    const sortedLayers = Array.from(layerMap.entries())
      .sort(([left], [right]) => left - right)
      .map(([layer, ids]) => ({
        layer,
        ids: ids.sort(
          (left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0)
        ),
      }));

    const maxRows = Math.max(...sortedLayers.map((entry) => entry.ids.length));

    sortedLayers.forEach(({ layer, ids }) => {
      const layerTop = componentTop + ((maxRows - ids.length) * ROW_HEIGHT) / 2;

      ids.forEach((blockId, index) => {
        positions.set(blockId, {
          x: START_X + layer * COLUMN_WIDTH,
          y: layerTop + index * ROW_HEIGHT,
        });
      });
    });

    componentTop += maxRows * ROW_HEIGHT + COMPONENT_GAP;
  }

  return blocks.map(
    (block) =>
      positions.get(block.id) ?? {
        x: START_X,
        y: START_Y,
      }
  );
}

export function modelToFlow(
  model: BlockModel,
  onNavigate: (blockId: string) => void,
  onParamChange: (blockId: string, paramName: string, newValue: string) => void
): { nodes: Node[]; edges: Edge[] } {
  const positions = autoLayout(model.blocks, model.connections);
  const blockById = new Map(model.blocks.map((block) => [block.id, block]));

  const nodes: Node[] = model.blocks.map((block, index) => ({
    id: block.id,
    type: 'blockNode',
    position: block.position ?? positions[index],
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    data: {
      block,
      diagnosticCount: model.diagnostics.filter(
        (diagnostic) => diagnostic.blockId === block.id
      ).length,
      onNavigate,
      onParamChange,
    } satisfies FlowNodeData,
  }));

  const edges: Edge[] = model.connections.map((connection, index) => ({
    ...(getOutputPort(blockById.get(connection.fromBlockId)).kind === 'mask'
      ? {
          markerEnd: undefined,
        }
      : {}),
    id: connection.id,
    source: connection.fromBlockId,
    target: connection.toBlockId,
    label: connection.label,
    sourceHandle: connection.fromPort,
    targetHandle: connection.toPort,
    type: 'smoothstep',
    animated: connection.kind === 'repeated',
    reconnectable: true,
    deletable: true,
    selectable: true,
    style: {
      stroke: getEdgeColor(connection, blockById.get(connection.fromBlockId)),
      strokeWidth: connection.kind === 'repeated' ? 2.5 : 2.2,
      strokeDasharray:
        getOutputPort(blockById.get(connection.fromBlockId)).kind === 'mask'
          ? '4 4'
          : connection.kind === 'custom'
            ? '8 6'
            : undefined,
    },
    labelShowBg: true,
    labelBgPadding: [8, 4],
    labelBgBorderRadius: 6,
    labelBgStyle: {
      fill: 'rgba(15, 23, 42, 0.92)',
    },
    labelStyle: {
      fill:
        getOutputPort(blockById.get(connection.fromBlockId)).kind === 'mask'
          ? '#a7f3d0'
          : connection.kind === 'custom'
            ? '#fcd34d'
            : '#cbd5f5',
      fontSize: 11,
      fontWeight: 600,
    },
    data: {
      connection,
    } satisfies FlowEdgeData,
  }));

  return { nodes, edges };
}

function getEdgeColor(
  connection: BlockConnection,
  sourceBlock: Block | undefined
): string {
  if (getOutputPort(sourceBlock).kind === 'mask') {
    return '#10b981';
  }
  if (connection.kind === 'custom') {
    return '#f59e0b';
  }
  if (connection.kind === 'repeated') {
    return '#22d3ee';
  }
  return '#6366f1';
}

function getOutputPort(block: Block | undefined) {
  return block?.ports?.output ?? getDefaultLibraryPorts().output;
}

export function getNodePositionMap(nodes: Node[]): Record<string, { x: number; y: number }> {
  return Object.fromEntries(
    nodes.map((node) => [
      node.id,
      {
        x: node.position.x,
        y: node.position.y,
      },
    ])
  );
}
