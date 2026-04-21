import React, { memo, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { CATEGORY_STYLES } from '../types';
import type { FlowNodeData } from '../flow';
import './BlockNode.css';

const BlockNodeView: React.FC<NodeProps> = ({ data, selected }) => {
  const { block, diagnosticCount, onNavigate, onParamChange } = data as FlowNodeData;
  const style = CATEGORY_STYLES[block.category];
  const [expanded, setExpanded] = useState(false);
  const [editingParam, setEditingParam] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const params = block.canvasParams ?? block.params;
  const inputPorts = block.ports.inputs;
  const outputPort = block.ports.output;
  const sourceLabel =
    block.nodeKind === 'operation'
      ? 'Operation node'
      : block.origin === 'canvas'
      ? block.generatable
        ? 'Canvas module'
        : 'Canvas only'
      : block.libraryKey
        ? 'Source · library bound'
        : `L${block.sourceRange.startLine}-${block.sourceRange.endLine}`;

  const handleNavigate = () => {
    if (block.origin === 'canvas') {
      return;
    }

    onNavigate?.(block.id);
  };

  const handleParamEdit = (
    paramName: string,
    currentValue: string,
    editable: boolean
  ) => {
    if (!editable) {
      return;
    }

    setEditingParam(paramName);
    setEditValue(currentValue);
  };

  const handleParamSave = (paramName: string) => {
    onParamChange?.(block.id, paramName, editValue);
    setEditingParam(null);
  };

  const handleKeyDown = (event: React.KeyboardEvent, paramName: string) => {
    if (event.key === 'Enter') {
      handleParamSave(paramName);
    } else if (event.key === 'Escape') {
      setEditingParam(null);
    }
  };

  const getPortTop = (index: number, total: number) =>
    `${Math.round(((index + 1) / (total + 1)) * 100)}%`;

  return (
    <div
      className={`block-node ${selected ? 'block-node--selected' : ''} ${
        !block.generatable ? 'block-node--nongeneratable' : ''
      }`}
      style={
        {
          '--block-color': style.color,
          '--block-gradient': style.gradient,
        } as React.CSSProperties
      }
    >
      {inputPorts.map((port, index) => (
        <Handle
          key={`input-${port.name}`}
          id={port.name}
          type="target"
          position={Position.Left}
          className={`block-node__handle ${
            port.kind === 'mask' ? 'block-node__handle--mask' : ''
          }`}
          style={{ top: getPortTop(index, inputPorts.length) }}
        />
      ))}

      <div className="block-node__header" onDoubleClick={handleNavigate}>
        <span className="block-node__icon">{style.icon}</span>
        <span className="block-node__title">{block.label}</span>
        {diagnosticCount ? (
          <span className="block-node__diagnostic">{diagnosticCount}</span>
        ) : null}
        {!block.generatable ? (
          <span className="block-node__status block-node__status--warning">
            No codegen
          </span>
        ) : block.generationKind === 'repeatable' ? (
          <span className="block-node__status">Repeat</span>
        ) : null}
        <span className="block-node__category">{block.category}</span>
      </div>

      <div className="block-node__instance">
        <span className="block-node__instance-label">instance</span>
        <span className="block-node__instance-name">{block.instanceName}</span>
      </div>

      <div className="block-node__ports">
        <div className="block-node__ports-side">
          {inputPorts.map((port) => (
            <div key={`input-label-${port.name}`} className="block-node__port-row">
              <span
                className={`block-node__port-chip ${
                  port.kind === 'mask' ? 'block-node__port-chip--mask' : ''
                }`}
              >
                {port.name}
              </span>
              <span className="block-node__port-meta">
                {port.required ? 'required' : 'optional'}
              </span>
            </div>
          ))}
        </div>
        <div className="block-node__ports-side block-node__ports-side--output">
          <div className="block-node__port-row">
            <span className="block-node__port-meta">output</span>
            <span
              className={`block-node__port-chip ${
                outputPort.kind === 'mask' ? 'block-node__port-chip--mask' : ''
              }`}
            >
              {outputPort.name}
            </span>
          </div>
        </div>
      </div>

      {block.subModules.length > 0 ? (
        <div className="block-node__modules">
          {block.subModules.slice(0, expanded ? undefined : 3).map((module) => (
            <div key={module.name} className="block-node__module">
              <div className="block-node__module-main">
                <span className="block-node__module-name">{module.name}</span>
                {module.repeatExpr ? (
                  <span className="block-node__module-repeat">x {module.repeatExpr}</span>
                ) : null}
              </div>
              <span className="block-node__module-type">
                {module.kind === 'module-list'
                  ? `ModuleList<${module.moduleType}>`
                  : module.moduleType}
              </span>
            </div>
          ))}
          {!expanded && block.subModules.length > 3 ? (
            <button
              className="block-node__expand-btn"
              onClick={() => setExpanded(true)}
            >
              +{block.subModules.length - 3} more
            </button>
          ) : null}
        </div>
      ) : null}

      {params.length > 0 ? (
        <div className="block-node__params">
          <div
            className="block-node__params-header"
            onClick={() => setExpanded(!expanded)}
          >
            <span>Parameters ({params.length})</span>
            <span className="block-node__chevron">{expanded ? '▾' : '▸'}</span>
          </div>
          {expanded ? (
            <div className="block-node__params-list">
              {params.map((param) => (
                <div key={param.name} className="block-node__param">
                  <span className="block-node__param-name">{param.name}</span>
                  {editingParam === param.name ? (
                    <input
                      className="block-node__param-input"
                      value={editValue}
                      onChange={(event) => setEditValue(event.target.value)}
                      onBlur={() => handleParamSave(param.name)}
                      onKeyDown={(event) => handleKeyDown(event, param.name)}
                      autoFocus
                    />
                  ) : (
                    <div className="block-node__param-value-group">
                      <span
                        className={`block-node__param-value ${
                          param.editable ? '' : 'block-node__param-value--readonly'
                        }`}
                        onDoubleClick={() =>
                          handleParamEdit(
                            param.name,
                            param.currentValue || param.defaultValue || '',
                            param.editable
                          )
                        }
                        title={
                          param.editable
                            ? 'Double-click to edit'
                            : 'Read-only parameter'
                        }
                      >
                        {param.currentValue || param.defaultValue || '-'}
                      </span>
                      {!param.editable ? (
                        <span className="block-node__param-readonly">read-only</span>
                      ) : null}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="block-node__source" onClick={handleNavigate}>
        <span className="block-node__source-label">{sourceLabel}</span>
      </div>

      <Handle
        id={outputPort.name}
        type="source"
        position={Position.Right}
        className={`block-node__handle ${
          outputPort.kind === 'mask' ? 'block-node__handle--mask' : ''
        }`}
        style={{ top: '50%' }}
      />
    </div>
  );
};

export default memo(BlockNodeView);
