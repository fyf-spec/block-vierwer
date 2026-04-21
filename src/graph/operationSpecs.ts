import {
  BlockParam,
  BlockPorts,
  LibraryModuleSpec,
  OperationKind,
  PortKind,
  PortSpec,
} from '../parser/types';

export interface OperationSpec {
  kind: OperationKind;
  label: string;
  category: LibraryModuleSpec['category'];
  ports: BlockPorts;
  params: BlockParam[];
}

export const DEFAULT_LIBRARY_INPUT: PortSpec = {
  name: 'x',
  kind: 'tensor',
  required: true,
  cardinality: 'one',
};

export const DEFAULT_LIBRARY_OUTPUT: PortSpec = {
  name: 'x',
  kind: 'tensor',
  required: true,
  cardinality: 'one',
};

const OPERATION_SPECS: Record<OperationKind, OperationSpec> = {
  residual_add: {
    kind: 'residual_add',
    label: 'ResidualAdd',
    category: 'container',
    ports: {
      inputs: [
        {
          name: 'inputs',
          kind: 'tensor',
          required: true,
          cardinality: 'many',
        },
      ],
      output: {
        name: 'x',
        kind: 'tensor',
        required: true,
        cardinality: 'one',
      },
    },
    params: [],
  },
  concat: {
    kind: 'concat',
    label: 'Concat',
    category: 'container',
    ports: {
      inputs: [
        {
          name: 'inputs',
          kind: 'tensor',
          required: true,
          cardinality: 'many',
        },
      ],
      output: {
        name: 'x',
        kind: 'tensor',
        required: true,
        cardinality: 'one',
      },
    },
    params: [
      {
        name: 'dim',
        type: 'int',
        defaultValue: '-1',
        currentValue: '-1',
        required: true,
        editable: true,
        valueType: 'number',
      },
    ],
  },
  attention_mask: {
    kind: 'attention_mask',
    label: 'AttentionMask',
    category: 'attention',
    ports: {
      inputs: [
        {
          name: 'x',
          kind: 'tensor',
          required: true,
          cardinality: 'one',
        },
      ],
      output: {
        name: 'attention_mask',
        kind: 'mask',
        required: true,
        cardinality: 'one',
      },
    },
    params: [
      {
        name: 'mode',
        type: 'str',
        defaultValue: '"runtime_or_causal"',
        currentValue: '"runtime_or_causal"',
        required: true,
        editable: true,
        valueType: 'string',
      },
    ],
  },
};

export function getDefaultLibraryPorts(): BlockPorts {
  return {
    inputs: [clonePort(DEFAULT_LIBRARY_INPUT)],
    output: clonePort(DEFAULT_LIBRARY_OUTPUT),
  };
}

export function clonePorts(ports: BlockPorts | undefined): BlockPorts {
  const normalized = ports ?? getDefaultLibraryPorts();
  return {
    inputs: normalized.inputs.map((port) => clonePort(port)),
    output: clonePort(normalized.output),
  };
}

export function clonePort(port: PortSpec): PortSpec {
  return {
    name: port.name,
    kind: port.kind,
    required: port.required,
    cardinality: port.cardinality,
  };
}

export function isPortKind(value: string): value is PortKind {
  return value === 'tensor' || value === 'mask';
}

export function getOperationSpec(kind: OperationKind): OperationSpec {
  const spec = OPERATION_SPECS[kind];
  return {
    ...spec,
    ports: clonePorts(spec.ports),
    params: spec.params.map((param) => ({ ...param })),
  };
}

export function listOperationSpecs(): OperationSpec[] {
  return (Object.keys(OPERATION_SPECS) as OperationKind[]).map((kind) =>
    getOperationSpec(kind)
  );
}

