export interface BlockModel {
  version: string;
  sourceFile: string;
  blocks: Block[];
  connections: BlockConnection[];
  diagnostics: ParseDiagnostic[];
}

export interface Block {
  id: string;
  label: string;
  className: string;
  category: BlockCategory;
  origin: BlockOrigin;
  nodeKind: BlockNodeKind;
  operationKind?: OperationKind;
  libraryKey?: string;
  instanceName: string;
  generatable: boolean;
  generationKind: BlockGenerationKind;
  ports: BlockPorts;
  sourceRange: SourceRange;
  params: BlockParam[];
  canvasParams?: BlockParam[];
  subModules: SubModule[];
  forwardFlow: ForwardEdge[];
  position?: CanvasPosition;
}

export type BlockOrigin = 'code' | 'canvas' | 'library-bound';

export type BlockGenerationKind = 'single' | 'repeatable';

export type BlockNodeKind = 'library' | 'operation';

export type OperationKind = 'residual_add' | 'concat' | 'attention_mask';

export type BlockCategory =
  | 'attention'
  | 'feedforward'
  | 'normalization'
  | 'embedding'
  | 'head'
  | 'container'
  | 'custom';

export interface CanvasPosition {
  x: number;
  y: number;
}

export interface SourceRange {
  startLine: number;
  endLine: number;
  startCol: number;
  endCol: number;
}

export type BlockParamValueType =
  | 'number'
  | 'string'
  | 'boolean'
  | 'none'
  | 'expression';

export type PortKind = 'tensor' | 'mask';

export type PortCardinality = 'one' | 'many';

export interface PortSpec {
  name: string;
  kind: PortKind;
  required: boolean;
  cardinality: PortCardinality;
}

export interface BlockPorts {
  inputs: PortSpec[];
  output: PortSpec;
}

export interface BlockParam {
  name: string;
  type?: string;
  defaultValue?: string;
  currentValue?: string;
  required?: boolean;
  editable: boolean;
  valueType: BlockParamValueType;
  sourceRange?: SourceRange;
  valueRange?: SourceRange;
}

export type SubModuleKind =
  | 'builtin'
  | 'custom'
  | 'module-list'
  | 'sequential';

export interface SubModule {
  name: string;
  moduleType: string;
  kind: SubModuleKind;
  args: string[];
  resolvedBlockId?: string;
  repeatExpr?: string;
  sourceRange?: SourceRange;
}

export interface ForwardEdge {
  from: string | string[];
  to: string;
  op?: string;
}

export type BlockConnectionKind = 'composition' | 'repeated' | 'custom';

export interface BlockConnection {
  id: string;
  fromBlockId: string;
  toBlockId: string;
  fromPort: string;
  toPort: string;
  kind: BlockConnectionKind;
  origin: BlockOrigin;
  label?: string;
}

export interface LibraryParamSpec {
  name: string;
  type: string;
  defaultValue?: string;
  required: boolean;
  valueType: BlockParamValueType;
}

export interface LibraryModuleSpec {
  key: string;
  label: string;
  className: string;
  category: BlockCategory;
  generationKind: BlockGenerationKind;
  inputs: PortSpec[];
  output: PortSpec;
  params: LibraryParamSpec[];
}

export interface LibraryRegistry {
  sourceFile: string;
  importPath: string;
  modules: LibraryModuleSpec[];
  diagnostics: ParseDiagnostic[];
}

export interface CanvasBlockDraft {
  id?: string;
  label: string;
  className?: string;
  position: CanvasPosition;
  category?: BlockCategory;
  nodeKind?: BlockNodeKind;
  operationKind?: OperationKind;
  libraryKey?: string;
  instanceName?: string;
  generatable?: boolean;
  generationKind?: BlockGenerationKind;
  ports?: BlockPorts;
  params?: BlockParam[];
  canvasParams?: BlockParam[];
}

export interface CanvasBlockUpdateDraft {
  blockId: string;
  label: string;
  category: BlockCategory;
  position?: CanvasPosition;
  instanceName?: string;
}

export interface CanvasConnectionDraft {
  connectionId?: string;
  replaceConnectionId?: string;
  sourceBlockId: string;
  targetBlockId: string;
  sourcePort: string;
  targetPort: string;
  label?: string;
}

export type ParseDiagnosticSeverity = 'warning' | 'error';

export interface ParseDiagnostic {
  code: string;
  message: string;
  severity: ParseDiagnosticSeverity;
  range: SourceRange;
  blockId?: string;
}

export interface CanvasParamUpdateDraft {
  blockId: string;
  paramName: string;
  newValue: string;
}

export type ExtensionToWebviewMessage =
  | { type: 'updateBlocks'; payload: BlockModel }
  | { type: 'highlightBlock'; payload: { blockId: string } }
  | { type: 'themeChanged'; payload: { kind: 'light' | 'dark' | 'high-contrast' } }
  | { type: 'parseError'; payload: { message: string; file: string } }
  | {
      type: 'libraryRegistryLoaded';
      payload: {
        filePath?: string;
        registry?: LibraryRegistry;
        diagnostics: ParseDiagnostic[];
        rootClassName: string;
      };
    }
  | {
      type: 'codegenValidationError';
      payload: { message: string; issues: string[] };
    }
  | { type: 'codegenCompleted'; payload: { filePath: string } };

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'requestParse'; payload: { filePath?: string } }
  | { type: 'selectLibraryFile' }
  | { type: 'updateRootClassName'; payload: { rootClassName: string } }
  | { type: 'navigateToBlock'; payload: { blockId: string } }
  | { type: 'updateParam'; payload: { blockId: string; paramName: string; newValue: string } }
  | { type: 'updateCanvasParam'; payload: CanvasParamUpdateDraft }
  | { type: 'updateLayout'; payload: { positions: Record<string, CanvasPosition> } }
  | { type: 'createCanvasBlock'; payload: CanvasBlockDraft }
  | { type: 'updateCanvasBlock'; payload: CanvasBlockUpdateDraft }
  | { type: 'deleteCanvasBlock'; payload: { blockId: string } }
  | { type: 'upsertCanvasConnection'; payload: CanvasConnectionDraft }
  | { type: 'deleteCanvasConnection'; payload: { connectionId: string } }
  | { type: 'resetCanvasState' }
  | { type: 'generateCode'; payload: { rootClassName: string } };

export const CATEGORY_STYLES: Record<
  BlockCategory,
  { color: string; gradient: string; icon: string }
> = {
  attention: {
    color: '#6366f1',
    gradient: 'linear-gradient(135deg, #6366f1 0%, #818cf8 100%)',
    icon: '🧠',
  },
  feedforward: {
    color: '#f59e0b',
    gradient: 'linear-gradient(135deg, #f59e0b 0%, #fbbf24 100%)',
    icon: '⚡',
  },
  normalization: {
    color: '#10b981',
    gradient: 'linear-gradient(135deg, #10b981 0%, #34d399 100%)',
    icon: '📏',
  },
  embedding: {
    color: '#8b5cf6',
    gradient: 'linear-gradient(135deg, #8b5cf6 0%, #a78bfa 100%)',
    icon: '🔤',
  },
  head: {
    color: '#ef4444',
    gradient: 'linear-gradient(135deg, #ef4444 0%, #f87171 100%)',
    icon: '🎯',
  },
  container: {
    color: '#3b82f6',
    gradient: 'linear-gradient(135deg, #3b82f6 0%, #60a5fa 100%)',
    icon: '📦',
  },
  custom: {
    color: '#6b7280',
    gradient: 'linear-gradient(135deg, #6b7280 0%, #9ca3af 100%)',
    icon: '🛠',
  },
};
