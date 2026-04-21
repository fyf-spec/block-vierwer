/**
 * BlockNode — Custom React Flow Node
 *
 * Renders a single LLM block as an interactive node on the canvas.
 * Displays class name, category icon, parameters, and sub-modules.
 */

import React, { memo, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { CATEGORY_STYLES } from '../types';
import type { FlowNodeData } from '../flow';
import './BlockNode.css';

const BlockNode: React.FC<NodeProps> = ({ data, selected }) => {
  const { block, diagnosticCount, onNavigate, onParamChange } = data as FlowNodeData;
  const style = CATEGORY_STYLES[block.category];
  const [expanded, setExpanded] = useState(false);
  const [editingParam, setEditingParam] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const resolvedSourceLabel =
    block.origin === 'canvas'
      ? 'Canvas only'
      : `L${block.sourceRange.startLine}-${block.sourceRange.endLine}`;
  const sourceLabel =
    block.origin === 'canvas'
      ? 'Canvas only'
      : `L${block.sourceRange.startLine}鈥搟block.sourceRange.endLine}`;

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

  const handleKeyDown = (e: React.KeyboardEvent, paramName: string) => {
    if (e.key === 'Enter') {
      handleParamSave(paramName);
    } else if (e.key === 'Escape') {
      setEditingParam(null);
    }
  };

  return (
    <div
      className={`block-node ${selected ? 'block-node--selected' : ''}`}
      style={{
        '--block-color': style.color,
        '--block-gradient': style.gradient,
      } as React.CSSProperties}
    >
      {/* Input handle */}
      <Handle
        type="target"
        position={Position.Left}
        className="block-node__handle"
      />

      {/* Header */}
      <div className="block-node__header" onDoubleClick={handleNavigate}>
        <span className="block-node__icon">{style.icon}</span>
        <span className="block-node__title">{block.label}</span>
        {diagnosticCount ? (
          <span className="block-node__diagnostic">{diagnosticCount}</span>
        ) : null}
        <span className="block-node__category">{block.category}</span>
      </div>

      {/* Sub-modules preview */}
      <div className="block-node__modules">
        {block.subModules.slice(0, expanded ? undefined : 3).map((mod) => (
          <div key={mod.name} className="block-node__module">
            <div className="block-node__module-main">
              <span className="block-node__module-name">{mod.name}</span>
              {mod.repeatExpr ? (
                <span className="block-node__module-repeat">× {mod.repeatExpr}</span>
              ) : null}
            </div>
            <span className="block-node__module-type">
              {mod.kind === 'module-list'
                ? `ModuleList<${mod.moduleType}>`
                : mod.moduleType}
            </span>
          </div>
        ))}
        {!expanded && block.subModules.length > 3 && (
          <button
            className="block-node__expand-btn"
            onClick={() => setExpanded(true)}
          >
            +{block.subModules.length - 3} more
          </button>
        )}
      </div>

      {/* Parameters (expandable) */}
      {block.params.length > 0 && (
        <div className="block-node__params">
          <div
            className="block-node__params-header"
            onClick={() => setExpanded(!expanded)}
          >
            <span>Parameters ({block.params.length})</span>
            <span className="block-node__chevron">
              {expanded ? '▾' : '▸'}
            </span>
          </div>
          {expanded && (
            <div className="block-node__params-list">
              {block.params.map((param) => (
                <div key={param.name} className="block-node__param">
                  <span className="block-node__param-name">{param.name}</span>
                  {editingParam === param.name ? (
                    <input
                      className="block-node__param-input"
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      onBlur={() => handleParamSave(param.name)}
                      onKeyDown={(e) => handleKeyDown(e, param.name)}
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
                        {param.currentValue || param.defaultValue || '—'}
                      </span>
                      {!param.editable ? (
                        <span className="block-node__param-readonly">read-only</span>
                      ) : null}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Source location badge */}
      <div className="block-node__source" onClick={handleNavigate}>
        <span className="block-node__source-label">{resolvedSourceLabel}</span>
        L{block.sourceRange.startLine}–{block.sourceRange.endLine}
      </div>

      {/* Output handle */}
      <Handle
        type="source"
        position={Position.Right}
        className="block-node__handle"
      />
    </div>
  );
};

export default memo(BlockNode);
