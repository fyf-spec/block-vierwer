import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  createCanvasBlockDefinition,
  createCanvasConnection,
  createEmptyCanvasGraphState,
  mergeCanvasGraphState,
  pruneCanvasGraphState,
  type CanvasGraphState,
} from './canvas/graphState';
import { generateModelCode } from './codegen/generateModelCode';
import {
  applyTextReplacement,
  extractRangeText,
  validateCanvasParamValue,
  validateParamUpdate,
} from './editor/paramWriter';
import {
  bindBlocksToLibrary,
  loadLibraryRegistryFromFile,
} from './library/libraryRegistry';
import { parseBlocks } from './parser/blockParser';
import {
  Block,
  BlockModel,
  BlockParam,
  CanvasParamUpdateDraft,
  CanvasPosition,
  LibraryRegistry,
  ParseDiagnostic,
} from './parser/types';
import { BlockViewerPanel } from './webview/BlockViewerPanel';

const LAYOUT_STORAGE_PREFIX = 'blockViewer.layout.v2:';
const CANVAS_GRAPH_STORAGE_PREFIX = 'blockViewer.canvasGraph.v2:';
const ROOT_CLASS_STORAGE_KEY = 'blockViewer.rootClassName';
const DEFAULT_ROOT_CLASS_NAME = 'GeneratedLanguageModel';
const REPARSE_DEBOUNCE_MS = 150;

let extensionContext: vscode.ExtensionContext;
let currentBaseModel: BlockModel | undefined;
let currentModel: BlockModel | undefined;
let currentCanvasGraphState: CanvasGraphState = createEmptyCanvasGraphState();
let currentLibraryFilePath: string | undefined;
let currentLibraryRegistry: LibraryRegistry | undefined;
let currentRootClassName = DEFAULT_ROOT_CLASS_NAME;
let outputChannel: vscode.OutputChannel;
let pendingParseTimer: NodeJS.Timeout | undefined;
let parseRequestId = 0;

export function activate(context: vscode.ExtensionContext) {
  extensionContext = context;
  outputChannel = vscode.window.createOutputChannel('Block Viewer');
  outputChannel.appendLine(
    `Block Viewer extension activated from ${context.extensionPath}.`
  );

  currentRootClassName = extensionContext.workspaceState.get<string>(
    ROOT_CLASS_STORAGE_KEY,
    DEFAULT_ROOT_CLASS_NAME
  );

  const openPanelCmd = vscode.commands.registerCommand(
    'blockViewer.openPanel',
    async () => {
      const panel = BlockViewerPanel.createOrShow(context.extensionUri);
      setupPanelHandlers(panel);
      await ensureLibraryRegistryLoaded();
      notifyLibraryState(panel);

      const doc = await resolvePythonDocument();
      if (doc) {
        await parseAndUpdate(doc);
      } else {
        panel.showParseError('Open a Python file to inspect its blocks.', '');
      }

      return panel;
    }
  );

  const parseFileCmd = vscode.commands.registerCommand(
    'blockViewer.parseCurrentFile',
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'python') {
        vscode.window.showWarningMessage(
          'Block Viewer: Open a Python file first.'
        );
        return undefined;
      }

      return parseAndUpdate(editor.document);
    }
  );

  const refreshCmd = vscode.commands.registerCommand(
    'blockViewer.refreshBlocks',
    async () => {
      const doc = await resolvePythonDocument();
      if (!doc) {
        return undefined;
      }

      await ensureLibraryRegistryLoaded();
      return parseAndUpdate(doc);
    }
  );

  const fileWatcher = vscode.workspace.onDidSaveTextDocument((doc) => {
    if (doc.languageId !== 'python' || !BlockViewerPanel.getInstance()) {
      return;
    }

    if (currentLibraryFilePath && doc.uri.fsPath === currentLibraryFilePath) {
      void refreshLibraryRegistry(doc.uri.fsPath);
      return;
    }

    scheduleParse(doc);
  });

  const editorChange = vscode.window.onDidChangeActiveTextEditor((editor) => {
    if (!BlockViewerPanel.getInstance()) {
      return;
    }

    if (editor?.document.languageId === 'python') {
      scheduleParse(editor.document);
    }
  });

  context.subscriptions.push(
    openPanelCmd,
    parseFileCmd,
    refreshCmd,
    fileWatcher,
    editorChange,
    outputChannel
  );
}

function setupPanelHandlers(panel: BlockViewerPanel): void {
  panel.onRequestParse(async (filePath?: string) => {
    notifyLibraryState(panel);
    const doc = await resolvePythonDocument(filePath);

    if (!doc) {
      outputChannel.appendLine('Block Viewer: No Python file found to parse.');
      panel.showParseError('Open a Python file to inspect its blocks.', '');
      return;
    }

    await parseAndUpdate(doc);
  });

  panel.onSelectLibraryFile(async () => {
    await selectLibraryFile();
  });

  panel.onUpdateRootClassName(async (rootClassName) => {
    await setRootClassName(rootClassName);
    notifyLibraryState(panel);
  });

  panel.onNavigateToBlock(async (blockId: string) => {
    if (!currentModel) {
      return;
    }

    const block = currentModel.blocks.find(
      (candidate: Block) => candidate.id === blockId
    );
    if (!block) {
      return;
    }

    if (block.origin === 'canvas' || block.sourceRange.startLine < 1) {
      vscode.window.showInformationMessage(
        'Canvas-only modules do not have a source location.'
      );
      return;
    }

    const uri = vscode.Uri.file(currentModel.sourceFile);
    const start = new vscode.Position(
      block.sourceRange.startLine - 1,
      block.sourceRange.startCol
    );
    const end = new vscode.Position(
      block.sourceRange.endLine - 1,
      block.sourceRange.endCol
    );

    await vscode.window.showTextDocument(uri, {
      selection: new vscode.Range(start, end),
      viewColumn: vscode.ViewColumn.One,
      preview: false,
    });
  });

  panel.onUpdateParam(async (blockId, paramName, newValue) => {
    await updateParameterValue(blockId, paramName, newValue);
  });

  panel.onUpdateCanvasParam(async (payload) => {
    await updateCanvasParameter(payload);
  });

  panel.onUpdateLayout(async (positions) => {
    if (!currentBaseModel) {
      return;
    }

    await saveLayout(currentBaseModel.sourceFile, positions);
    updateMergedModel();
  });

  panel.onCreateCanvasBlock(async (payload) => {
    if (!currentBaseModel) {
      return;
    }

    await applyCanvasGraphUpdate((graphState) => ({
      ...graphState,
      virtualBlocks: [
        ...graphState.virtualBlocks.filter((block) => block.id !== payload.id),
        createCanvasBlockDefinition(payload),
      ],
    }));
  });

  panel.onUpdateCanvasBlock(async ({ blockId, label, category, position, instanceName }) => {
    if (!currentBaseModel) {
      return;
    }

    await applyCanvasGraphUpdate((graphState) => ({
      ...graphState,
      virtualBlocks: graphState.virtualBlocks.map((block) =>
        block.id === blockId
          ? {
              ...block,
              label: label.trim() || block.label,
              className: label.trim() || block.className,
              category,
              position: position ?? block.position,
              instanceName: instanceName?.trim() || block.instanceName,
            }
          : block
      ),
    }));
  });

  panel.onDeleteCanvasBlock(async (blockId) => {
    if (!currentBaseModel || !currentModel) {
      return;
    }

    const targetBlock = currentModel.blocks.find((block) => block.id === blockId);
    if (!targetBlock) {
      return;
    }

    await applyCanvasGraphUpdate((graphState) => {
      const shouldHideCodeBlock = targetBlock.origin !== 'canvas';

      return {
        ...graphState,
        hiddenBlockIds: shouldHideCodeBlock
          ? Array.from(new Set([...graphState.hiddenBlockIds, blockId]))
          : graphState.hiddenBlockIds.filter((candidate) => candidate !== blockId),
        virtualBlocks: graphState.virtualBlocks.filter(
          (block) => block.id !== blockId
        ),
        virtualConnections: graphState.virtualConnections.filter(
          (connection) =>
            connection.fromBlockId !== blockId && connection.toBlockId !== blockId
        ),
        blockParamOverrides: Object.fromEntries(
          Object.entries(graphState.blockParamOverrides).filter(
            ([candidateId]) => candidateId !== blockId
          )
        ),
      };
    });
  });

  panel.onUpsertCanvasConnection(async (payload) => {
    if (!currentBaseModel || !currentModel) {
      return;
    }

    await applyCanvasGraphUpdate((graphState) => {
      const existingVisibleConnection = currentModel?.connections.find(
        (connection) =>
          connection.id === payload.connectionId ||
          connection.id === payload.replaceConnectionId
      );
      const existingVirtualConnection = payload.connectionId
        ? graphState.virtualConnections.find(
            (connection) => connection.id === payload.connectionId
          )
        : undefined;
      const replaceConnectionId =
        payload.replaceConnectionId ??
        (existingVisibleConnection?.origin !== 'canvas'
          ? existingVisibleConnection?.id
          : undefined);
      const nextLabel = payload.label ?? existingVisibleConnection?.label;

      return {
        ...graphState,
        hiddenConnectionIds: replaceConnectionId
          ? Array.from(
              new Set([...graphState.hiddenConnectionIds, replaceConnectionId])
            )
          : graphState.hiddenConnectionIds,
        virtualConnections: [
          ...graphState.virtualConnections.filter(
            (connection) =>
              connection.id !== payload.connectionId &&
              connection.id !== payload.replaceConnectionId
          ),
          createCanvasConnection(
            payload.sourceBlockId,
            payload.targetBlockId,
            payload.sourcePort,
            payload.targetPort,
            nextLabel,
            existingVirtualConnection?.id ?? payload.connectionId
          ),
        ],
      };
    });
  });

  panel.onDeleteCanvasConnection(async (connectionId) => {
    if (!currentBaseModel || !currentModel) {
      return;
    }

    const targetConnection = currentModel.connections.find(
      (connection) => connection.id === connectionId
    );
    if (!targetConnection) {
      return;
    }

    await applyCanvasGraphUpdate((graphState) => ({
      ...graphState,
      hiddenConnectionIds:
        targetConnection.origin !== 'canvas'
          ? Array.from(new Set([...graphState.hiddenConnectionIds, connectionId]))
          : graphState.hiddenConnectionIds,
      virtualConnections: graphState.virtualConnections.filter(
        (connection) => connection.id !== connectionId
      ),
    }));
  });

  panel.onResetCanvasState(async () => {
    if (!currentBaseModel) {
      return;
    }

    currentCanvasGraphState = createEmptyCanvasGraphState();
    await saveCanvasGraphState(
      currentBaseModel.sourceFile,
      currentCanvasGraphState
    );
    updateMergedModel();
  });

  panel.onGenerateCode(async (rootClassName) => {
    await generateCodeToFile(rootClassName);
  });
}

async function updateParameterValue(
  blockId: string,
  paramName: string,
  newValue: string
): Promise<void> {
  const sourceFile = currentBaseModel?.sourceFile ?? currentModel?.sourceFile;
  if (!sourceFile) {
    return;
  }

  const documentUri = vscode.Uri.file(sourceFile);
  const document = await vscode.workspace.openTextDocument(documentUri);
  const originalSource = document.getText();

  let workingBaseModel =
    currentBaseModel ?? (await parseBlocks(originalSource, document.uri.fsPath));
  let workingModel = mergeForSourceFile(workingBaseModel);
  let target = findBlockParam(workingModel, blockId, paramName);

  if (!target) {
    workingBaseModel = await parseBlocks(originalSource, document.uri.fsPath);
    workingModel = mergeForSourceFile(workingBaseModel);
    currentBaseModel = workingBaseModel;
    currentModel = workingModel;
    BlockViewerPanel.getInstance()?.updateBlocks(workingModel);
    target = findBlockParam(workingModel, blockId, paramName);
  }

  if (!target) {
    vscode.window.showErrorMessage(
      `Block Viewer: Could not find ${blockId}.${paramName} in the current file.`
    );
    return;
  }

  if (target.block.origin === 'canvas') {
    vscode.window.showWarningMessage(
      'Canvas-only modules do not support source parameter editing.'
    );
    return;
  }

  const validation = validateParamUpdate(target.param, newValue);
  if (!validation.ok) {
    vscode.window.showWarningMessage(validation.message);
    return;
  }

  const currentRangeText = extractRangeText(originalSource, target.param.valueRange!);
  const expectedText =
    target.param.currentValue ??
    target.param.defaultValue ??
    currentRangeText;

  if (currentRangeText !== expectedText) {
    workingBaseModel = await parseBlocks(originalSource, document.uri.fsPath);
    workingModel = mergeForSourceFile(workingBaseModel);
    currentBaseModel = workingBaseModel;
    currentModel = workingModel;
    BlockViewerPanel.getInstance()?.updateBlocks(workingModel);
    target = findBlockParam(workingModel, blockId, paramName);
  }

  if (!target || !target.param.valueRange) {
    vscode.window.showErrorMessage(
      `Block Viewer: ${blockId}.${paramName} is no longer editable in the current document.`
    );
    return;
  }

  const previewSource = applyTextReplacement(
    originalSource,
    target.param.valueRange,
    validation.replacement
  );
  const previewModel = mergeForSourceFile(
    await parseBlocks(previewSource, document.uri.fsPath)
  );
  const previewTarget = findBlockParam(previewModel, blockId, paramName);

  if (!previewTarget) {
    vscode.window.showErrorMessage(
      `Block Viewer: Updating ${paramName} would invalidate the parsed block model.`
    );
    return;
  }

  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    document.uri,
    toVsCodeRange(target.param.valueRange),
    validation.replacement
  );

  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    vscode.window.showErrorMessage(
      `Block Viewer: Failed to update ${paramName} in the source file.`
    );
    return;
  }

  try {
    const refreshedDocument = await vscode.workspace.openTextDocument(document.uri);
    const refreshedBaseModel = await parseBlocks(
      refreshedDocument.getText(),
      refreshedDocument.uri.fsPath
    );
    currentBaseModel = refreshedBaseModel;
    currentCanvasGraphState = loadCanvasGraphState(refreshedBaseModel.sourceFile);
    currentModel = mergeForSourceFile(refreshedBaseModel);
    BlockViewerPanel.getInstance()?.updateBlocks(currentModel);
  } catch (error) {
    const refreshedDocument = await vscode.workspace.openTextDocument(document.uri);
    const rollbackEdit = new vscode.WorkspaceEdit();
    rollbackEdit.replace(
      refreshedDocument.uri,
      new vscode.Range(
        refreshedDocument.positionAt(0),
        refreshedDocument.positionAt(refreshedDocument.getText().length)
      ),
      originalSource
    );
    await vscode.workspace.applyEdit(rollbackEdit);

    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(
      `Block Viewer: The update was reverted because re-parse failed: ${message}`
    );

    const rolledBackBaseModel = await parseBlocks(originalSource, document.uri.fsPath);
    currentBaseModel = rolledBackBaseModel;
    currentCanvasGraphState = loadCanvasGraphState(rolledBackBaseModel.sourceFile);
    currentModel = mergeForSourceFile(rolledBackBaseModel);
    BlockViewerPanel.getInstance()?.updateBlocks(currentModel);
  }
}

async function updateCanvasParameter(
  payload: CanvasParamUpdateDraft
): Promise<void> {
  if (!currentBaseModel || !currentModel) {
    return;
  }

  const target = findBlockParam(currentModel, payload.blockId, payload.paramName);
  if (!target) {
    vscode.window.showWarningMessage(
      `Block Viewer: Could not find ${payload.blockId}.${payload.paramName}.`
    );
    return;
  }

  const validation = validateCanvasParamValue(target.param, payload.newValue);
  if (!validation.ok) {
    vscode.window.showWarningMessage(validation.message);
    return;
  }

  await applyCanvasGraphUpdate((graphState) => ({
    ...graphState,
    blockParamOverrides: {
      ...graphState.blockParamOverrides,
      [payload.blockId]: {
        ...(graphState.blockParamOverrides[payload.blockId] ?? {}),
        [payload.paramName]: validation.replacement,
      },
    },
    virtualBlocks: graphState.virtualBlocks.map((block) =>
      block.id === payload.blockId
        ? {
            ...block,
            params: (block.params ?? block.canvasParams ?? []).map((param) =>
              param.name === payload.paramName
                ? { ...param, currentValue: validation.replacement }
                : param
            ),
            canvasParams: (block.canvasParams ?? block.params ?? []).map((param) =>
              param.name === payload.paramName
                ? { ...param, currentValue: validation.replacement }
                : param
            ),
          }
        : block
    ),
  }));
}

async function parseAndUpdate(
  doc: vscode.TextDocument
): Promise<BlockModel | undefined> {
  const requestId = ++parseRequestId;

  try {
    const parsedModel = await parseBlocks(doc.getText(), doc.uri.fsPath);
    currentCanvasGraphState = loadCanvasGraphState(parsedModel.sourceFile);
    const model = mergeForSourceFile(parsedModel);

    if (requestId !== parseRequestId) {
      return model;
    }

    currentBaseModel = parsedModel;
    currentModel = model;
    outputChannel.appendLine(
      `Parsed ${doc.fileName}: ${model.blocks.length} block(s), ${model.diagnostics.length} diagnostic(s).`
    );

    const panel = BlockViewerPanel.getInstance();
    if (panel) {
      panel.updateBlocks(model);
      notifyLibraryState(panel);
    }

    return model;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine(`Parse error in ${doc.fileName}: ${message}`);
    BlockViewerPanel.getInstance()?.showParseError(message, doc.uri.fsPath);
    return undefined;
  }
}

function scheduleParse(doc: vscode.TextDocument): void {
  if (pendingParseTimer) {
    clearTimeout(pendingParseTimer);
  }

  pendingParseTimer = setTimeout(() => {
    void parseAndUpdate(doc);
    pendingParseTimer = undefined;
  }, REPARSE_DEBOUNCE_MS);
}

function getActivePythonDocument(): vscode.TextDocument | undefined {
  const document = vscode.window.activeTextEditor?.document;
  return document?.languageId === 'python' ? document : undefined;
}

async function resolvePythonDocument(
  filePath?: string
): Promise<vscode.TextDocument | undefined> {
  if (filePath) {
    const uri = vscode.Uri.file(filePath);
    const doc = await vscode.workspace.openTextDocument(uri);
    return doc.languageId === 'python' ? doc : undefined;
  }

  const activeDocument = getActivePythonDocument();
  if (activeDocument) {
    return activeDocument;
  }

  const currentSourceFile = currentBaseModel?.sourceFile ?? currentModel?.sourceFile;
  if (currentSourceFile) {
    const currentDocument = await vscode.workspace.openTextDocument(
      vscode.Uri.file(currentSourceFile)
    );
    if (currentDocument.languageId === 'python') {
      return currentDocument;
    }
  }

  const visiblePythonEditor = vscode.window.visibleTextEditors.find(
    (editor) => editor.document.languageId === 'python'
  );
  return visiblePythonEditor?.document;
}

function mergeForSourceFile(baseModel: BlockModel): BlockModel {
  const normalizedGraphState = pruneCanvasGraphState(
    currentCanvasGraphState,
    baseModel
  );
  currentCanvasGraphState = normalizedGraphState;

  const mergedModel = mergeCanvasGraphState(
    baseModel,
    normalizedGraphState,
    getSavedLayout(baseModel.sourceFile)
  );

  return bindBlocksToLibrary(
    mergedModel,
    currentLibraryRegistry,
    normalizedGraphState.blockParamOverrides
  );
}

async function applyCanvasGraphUpdate(
  updater: (graphState: CanvasGraphState) => CanvasGraphState
): Promise<void> {
  if (!currentBaseModel) {
    return;
  }

  const nextState = pruneCanvasGraphState(
    updater(currentCanvasGraphState),
    currentBaseModel
  );
  currentCanvasGraphState = nextState;
  await saveCanvasGraphState(currentBaseModel.sourceFile, nextState);
  updateMergedModel();
}

function updateMergedModel(): void {
  if (!currentBaseModel) {
    return;
  }

  currentModel = mergeForSourceFile(currentBaseModel);
  const panel = BlockViewerPanel.getInstance();
  if (panel && currentModel) {
    panel.updateBlocks(currentModel);
    notifyLibraryState(panel);
  }
}

async function selectLibraryFile(): Promise<void> {
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: 'Use Module Library',
    filters: {
      Python: ['py'],
    },
  });

  const filePath = selected?.[0]?.fsPath;
  if (!filePath) {
    return;
  }

  currentLibraryFilePath = filePath;
  await refreshLibraryRegistry(filePath);

  if (!currentBaseModel) {
    const document = await resolvePythonDocument();
    if (document) {
      await parseAndUpdate(document);
    }
  }
}

async function ensureLibraryRegistryLoaded(): Promise<void> {
  if (!currentLibraryFilePath) {
    currentLibraryRegistry = undefined;
    return;
  }

  if (
    currentLibraryRegistry &&
    currentLibraryRegistry.sourceFile === currentLibraryFilePath
  ) {
    return;
  }

  await refreshLibraryRegistry(currentLibraryFilePath);
}

async function refreshLibraryRegistry(filePath: string): Promise<void> {
  try {
    currentLibraryRegistry = await loadLibraryRegistryFromFile(filePath);
    outputChannel.appendLine(
      `Loaded module library ${filePath}: ${currentLibraryRegistry.modules.length} module(s), ${currentLibraryRegistry.diagnostics.length} diagnostic(s).`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    currentLibraryRegistry = {
      sourceFile: filePath,
      importPath: '',
      modules: [],
      diagnostics: [createErrorDiagnostic('library-load-error', message)],
    };
    outputChannel.appendLine(`Failed to load module library ${filePath}: ${message}`);
  }

  if (currentBaseModel) {
    updateMergedModel();
  } else {
    notifyLibraryState();
  }
}

async function setRootClassName(rootClassName: string): Promise<void> {
  currentRootClassName = rootClassName.trim() || DEFAULT_ROOT_CLASS_NAME;
  await extensionContext.workspaceState.update(
    ROOT_CLASS_STORAGE_KEY,
    currentRootClassName
  );
}

function notifyLibraryState(panel = BlockViewerPanel.getInstance()): void {
  if (!panel) {
    return;
  }

  panel.postMessage({
    type: 'libraryRegistryLoaded',
    payload: {
      filePath: currentLibraryFilePath,
      registry: currentLibraryRegistry,
      diagnostics: currentLibraryRegistry?.diagnostics ?? [],
      rootClassName: currentRootClassName,
    },
  });
}

async function generateCodeToFile(rootClassName: string): Promise<void> {
  await setRootClassName(rootClassName);
  const panel = BlockViewerPanel.getInstance();
  notifyLibraryState(panel);

  if (!currentModel || !currentLibraryRegistry) {
    const issues = ['Parse a Python file and load a valid module library first.'];
    panel?.postMessage({
      type: 'codegenValidationError',
      payload: {
        message: 'Code generation is blocked.',
        issues,
      },
    });
    vscode.window.showErrorMessage(issues[0]);
    return;
  }

  const generation = generateModelCode(
    currentModel,
    currentLibraryRegistry,
    currentRootClassName
  );

  if (!generation.ok) {
    panel?.postMessage({
      type: 'codegenValidationError',
      payload: {
        message: 'Code generation is blocked.',
        issues: generation.issues,
      },
    });
    vscode.window.showErrorMessage(generation.issues[0] ?? 'Code generation failed.');
    return;
  }

  const defaultDirectory = vscode.Uri.file(
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      path.dirname(currentModel.sourceFile)
  );
  const defaultFileName = `${slugify(currentRootClassName) || 'generated_language_model'}.py`;
  const targetUri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.joinPath(defaultDirectory, defaultFileName),
    filters: {
      Python: ['py'],
    },
    saveLabel: 'Generate Model Code',
  });

  if (!targetUri) {
    return;
  }

  await vscode.workspace.fs.writeFile(
    targetUri,
    new TextEncoder().encode(generation.code)
  );

  const generatedDocument = await vscode.workspace.openTextDocument(targetUri);
  await vscode.window.showTextDocument(generatedDocument, {
    preview: false,
    viewColumn: vscode.ViewColumn.One,
  });

  panel?.postMessage({
    type: 'codegenCompleted',
    payload: { filePath: targetUri.fsPath },
  });
  vscode.window.showInformationMessage(
    `Block Viewer: Generated model code in ${targetUri.fsPath}.`
  );
}

function getSavedLayout(sourceFile: string): Record<string, CanvasPosition> {
  return extensionContext.workspaceState.get<Record<string, CanvasPosition>>(
    getLayoutStorageKey(sourceFile),
    {}
  );
}

async function saveLayout(
  sourceFile: string,
  positions: Record<string, CanvasPosition>
): Promise<void> {
  await extensionContext.workspaceState.update(
    getLayoutStorageKey(sourceFile),
    positions
  );
}

function getLayoutStorageKey(sourceFile: string): string {
  return `${LAYOUT_STORAGE_PREFIX}${sourceFile}`;
}

function loadCanvasGraphState(sourceFile: string): CanvasGraphState {
  const storedState = extensionContext.workspaceState.get<CanvasGraphState>(
    getCanvasGraphStorageKey(sourceFile)
  );
  if (!storedState) {
    return createEmptyCanvasGraphState();
  }

  return {
    hiddenBlockIds: storedState.hiddenBlockIds ?? [],
    hiddenConnectionIds: storedState.hiddenConnectionIds ?? [],
    virtualBlocks: storedState.virtualBlocks ?? [],
    virtualConnections: storedState.virtualConnections ?? [],
    blockParamOverrides: storedState.blockParamOverrides ?? {},
  };
}

async function saveCanvasGraphState(
  sourceFile: string,
  graphState: CanvasGraphState
): Promise<void> {
  await extensionContext.workspaceState.update(
    getCanvasGraphStorageKey(sourceFile),
    graphState
  );
}

function getCanvasGraphStorageKey(sourceFile: string): string {
  return `${CANVAS_GRAPH_STORAGE_PREFIX}${sourceFile}`;
}

function findBlockParam(
  model: BlockModel,
  blockId: string,
  paramName: string
): { block: Block; param: BlockParam } | undefined {
  const block = model.blocks.find((candidate) => candidate.id === blockId);
  const param = (block?.canvasParams ?? block?.params)?.find(
    (candidate) => candidate.name === paramName
  );

  return block && param ? { block, param } : undefined;
}

function toVsCodeRange(range: NonNullable<BlockParam['valueRange']>): vscode.Range {
  return new vscode.Range(
    new vscode.Position(range.startLine - 1, range.startCol),
    new vscode.Position(range.endLine - 1, range.endCol)
  );
}

function createErrorDiagnostic(code: string, message: string): ParseDiagnostic {
  return {
    code,
    severity: 'error',
    message,
    range: {
      startLine: 1,
      endLine: 1,
      startCol: 0,
      endCol: 1,
    },
  };
}

function slugify(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

export function deactivate() {
  if (pendingParseTimer) {
    clearTimeout(pendingParseTimer);
  }
}
