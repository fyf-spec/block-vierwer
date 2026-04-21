/**
 * BlockViewerPanel — Manages the Webview Panel lifecycle
 *
 * Handles creation, disposal, state persistence, and message passing
 * between the Extension Host and the React-based Webview UI.
 */

import * as vscode from 'vscode';
import {
  BlockModel,
  CanvasBlockDraft,
  CanvasParamUpdateDraft,
  CanvasBlockUpdateDraft,
  CanvasConnectionDraft,
  CanvasPosition,
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage,
} from '../parser/types';

export class BlockViewerPanel {
  public static readonly viewType = 'blockViewer.panel';

  /** Singleton — only one panel at a time */
  private static _instance: BlockViewerPanel | undefined;

  private readonly _panel: vscode.WebviewPanel;
  private readonly _extensionUri: vscode.Uri;
  private _disposables: vscode.Disposable[] = [];

  // Callbacks for message handling
  private _onSelectLibraryFile?: () => void;
  private _onUpdateRootClassName?: (rootClassName: string) => void;
  private _onNavigateToBlock?: (blockId: string) => void;
  private _onUpdateParam?: (blockId: string, paramName: string, newValue: string) => void;
  private _onUpdateCanvasParam?: (payload: CanvasParamUpdateDraft) => void;
  private _onUpdateLayout?: (positions: Record<string, CanvasPosition>) => void;
  private _onRequestParse?: (filePath?: string) => void;
  private _onCreateCanvasBlock?: (payload: CanvasBlockDraft) => void;
  private _onUpdateCanvasBlock?: (payload: CanvasBlockUpdateDraft) => void;
  private _onDeleteCanvasBlock?: (blockId: string) => void;
  private _onUpsertCanvasConnection?: (payload: CanvasConnectionDraft) => void;
  private _onDeleteCanvasConnection?: (connectionId: string) => void;
  private _onResetCanvasState?: () => void;
  private _onGenerateCode?: (rootClassName: string) => void;
  private _isDisposed = false;

  // -------------------------------------------------------------------------
  // Public static API
  // -------------------------------------------------------------------------

  /**
   * Show (or re-focus) the Block Viewer panel.
   */
  public static createOrShow(extensionUri: vscode.Uri): BlockViewerPanel {
    const column = vscode.ViewColumn.Beside;

    // If we already have a panel, show it
    if (BlockViewerPanel._instance) {
      BlockViewerPanel._instance._panel.reveal(column);
      return BlockViewerPanel._instance;
    }

    // Otherwise, create a new panel
    const panel = vscode.window.createWebviewPanel(
      BlockViewerPanel.viewType,
      'Block Viewer',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(extensionUri, 'media'),
          vscode.Uri.joinPath(extensionUri, 'webview-ui', 'dist'),
        ],
      }
    );

    BlockViewerPanel._instance = new BlockViewerPanel(panel, extensionUri);
    return BlockViewerPanel._instance;
  }

  /**
   * Get the current instance if it exists.
   */
  public static getInstance(): BlockViewerPanel | undefined {
    return BlockViewerPanel._instance;
  }

  // -------------------------------------------------------------------------
  // Constructor
  // -------------------------------------------------------------------------

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    this._panel = panel;
    this._extensionUri = extensionUri;

    // Set the webview's initial HTML content
    this._panel.webview.html = this._getHtmlForWebview(this._panel.webview);

    // Set panel icon
    this._panel.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, 'media', 'icon-light.svg'),
      dark: vscode.Uri.joinPath(extensionUri, 'media', 'icon-dark.svg'),
    };

    // Handle messages from the webview
    this._panel.webview.onDidReceiveMessage(
      (message: WebviewToExtensionMessage) => this._handleMessage(message),
      null,
      this._disposables
    );

    // Handle disposal
    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    // Update content when theme changes
    vscode.window.onDidChangeActiveColorTheme(
      (theme) => {
        this.postMessage({
          type: 'themeChanged',
          payload: {
            kind:
              theme.kind === vscode.ColorThemeKind.Dark
                ? 'dark'
                : theme.kind === vscode.ColorThemeKind.HighContrast
                  ? 'high-contrast'
                  : 'light',
          },
        });
      },
      null,
      this._disposables
    );
  }

  // -------------------------------------------------------------------------
  // Public methods
  // -------------------------------------------------------------------------

  /**
   * Send updated blocks to the webview.
   */
  public updateBlocks(model: BlockModel): void {
    this.postMessage({ type: 'updateBlocks', payload: model });
  }

  /**
   * Highlight a specific block in the webview.
   */
  public highlightBlock(blockId: string): void {
    this.postMessage({ type: 'highlightBlock', payload: { blockId } });
  }

  /**
   * Send a parse error to the webview.
   */
  public showParseError(message: string, file: string): void {
    this.postMessage({ type: 'parseError', payload: { message, file } });
  }

  /**
   * Register message handlers.
   */
  public onNavigateToBlock(callback: (blockId: string) => void): void {
    this._onNavigateToBlock = callback;
  }

  public onSelectLibraryFile(callback: () => void): void {
    this._onSelectLibraryFile = callback;
  }

  public onUpdateRootClassName(callback: (rootClassName: string) => void): void {
    this._onUpdateRootClassName = callback;
  }

  public onUpdateParam(
    callback: (blockId: string, paramName: string, newValue: string) => void
  ): void {
    this._onUpdateParam = callback;
  }

  public onUpdateCanvasParam(
    callback: (payload: CanvasParamUpdateDraft) => void
  ): void {
    this._onUpdateCanvasParam = callback;
  }

  public onRequestParse(callback: (filePath?: string) => void): void {
    this._onRequestParse = callback;
  }

  public onCreateCanvasBlock(callback: (payload: CanvasBlockDraft) => void): void {
    this._onCreateCanvasBlock = callback;
  }

  public onUpdateCanvasBlock(
    callback: (payload: CanvasBlockUpdateDraft) => void
  ): void {
    this._onUpdateCanvasBlock = callback;
  }

  public onDeleteCanvasBlock(callback: (blockId: string) => void): void {
    this._onDeleteCanvasBlock = callback;
  }

  public onUpsertCanvasConnection(
    callback: (payload: CanvasConnectionDraft) => void
  ): void {
    this._onUpsertCanvasConnection = callback;
  }

  public onDeleteCanvasConnection(callback: (connectionId: string) => void): void {
    this._onDeleteCanvasConnection = callback;
  }

  public onResetCanvasState(callback: () => void): void {
    this._onResetCanvasState = callback;
  }

  public onUpdateLayout(
    callback: (positions: Record<string, CanvasPosition>) => void
  ): void {
    this._onUpdateLayout = callback;
  }

  public onGenerateCode(callback: (rootClassName: string) => void): void {
    this._onGenerateCode = callback;
  }

  /**
   * Post a message to the webview.
   */
  public postMessage(message: ExtensionToWebviewMessage): void {
    this._panel.webview.postMessage(message);
  }

  /**
   * Dispose of the panel and clean up.
   */
  public dispose(): void {
    if (this._isDisposed) {
      return;
    }

    this._isDisposed = true;
    BlockViewerPanel._instance = undefined;

    while (this._disposables.length) {
      const disposable = this._disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Private methods
  // -------------------------------------------------------------------------

  /**
   * Handle messages received from the webview.
   */
  private _handleMessage(message: unknown): void {
    const normalizedMessage = message as
      | (WebviewToExtensionMessage & { type?: unknown })
      | undefined;
    const messageType = String(normalizedMessage?.type ?? '').trim();

    switch (messageType) {
      case 'ready':
        // Webview is ready — trigger initial parse
        this._onRequestParse?.();
        break;

      case 'requestParse':
        this._onRequestParse?.(
          (normalizedMessage as Extract<WebviewToExtensionMessage, { type: 'requestParse' }>).payload.filePath
        );
        break;

      case 'selectLibraryFile':
        this._onSelectLibraryFile?.();
        break;

      case 'updateRootClassName':
        this._onUpdateRootClassName?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'updateRootClassName' }
          >).payload.rootClassName
        );
        break;

      case 'createCanvasBlock':
        this._onCreateCanvasBlock?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'createCanvasBlock' }
          >).payload
        );
        break;

      case 'updateCanvasBlock':
        this._onUpdateCanvasBlock?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'updateCanvasBlock' }
          >).payload
        );
        break;

      case 'deleteCanvasBlock':
        this._onDeleteCanvasBlock?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'deleteCanvasBlock' }
          >).payload.blockId
        );
        break;

      case 'upsertCanvasConnection':
        this._onUpsertCanvasConnection?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'upsertCanvasConnection' }
          >).payload
        );
        break;

      case 'deleteCanvasConnection':
        this._onDeleteCanvasConnection?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'deleteCanvasConnection' }
          >).payload.connectionId
        );
        break;

      case 'resetCanvasState':
        this._onResetCanvasState?.();
        break;

      case 'navigateToBlock':
        this._onNavigateToBlock?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'navigateToBlock' }
          >).payload.blockId
        );
        break;

      case 'updateParam':
        this._onUpdateParam?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'updateParam' }
          >).payload.blockId,
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'updateParam' }
          >).payload.paramName,
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'updateParam' }
          >).payload.newValue
        );
        break;

      case 'updateCanvasParam':
        this._onUpdateCanvasParam?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'updateCanvasParam' }
          >).payload
        );
        break;

      case 'updateLayout':
        this._onUpdateLayout?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'updateLayout' }
          >).payload.positions
        );
        break;

      case 'generateCode':
        this._onGenerateCode?.(
          (normalizedMessage as Extract<
            WebviewToExtensionMessage,
            { type: 'generateCode' }
          >).payload.rootClassName
        );
        break;

      default:
        console.warn('[BlockViewer] Unknown message from webview:', {
          type: normalizedMessage?.type,
          normalizedType: messageType,
          message,
        });
    }
  }

  /**
   * Build the HTML document for the webview.
   *
   * In development, this loads the Vite dev server.
   * In production, this loads the bundled assets from webview-ui/dist.
   */
  private _getHtmlForWebview(webview: vscode.Webview): string {
    // Try to load built assets
    const distPath = vscode.Uri.joinPath(this._extensionUri, 'webview-ui', 'dist');

    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(distPath, 'assets', 'index.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(distPath, 'assets', 'index.css')
    );

    const nonce = getNonce();

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="
        default-src 'none';
        style-src ${webview.cspSource} 'unsafe-inline';
        script-src 'nonce-${nonce}';
        font-src ${webview.cspSource};
        img-src ${webview.cspSource} data: https:;
    ">
    <link rel="stylesheet" href="${styleUri}">
    <title>Block Viewer</title>
</head>
<body>
    <div id="root"></div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

/**
 * Generate a random nonce for Content Security Policy.
 */
function getNonce(): string {
  let text = '';
  const possible =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
