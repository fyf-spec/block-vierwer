import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';

export async function runSmokeTests(): Promise<void> {
  const extension = vscode.extensions.getExtension('block-viewer.block-viewer');
  await extension?.activate();

  const samplePath = path.resolve(
    __dirname,
    '../../../samples/sample_model.py'
  );
  const document = await vscode.workspace.openTextDocument(samplePath);
  await vscode.window.showTextDocument(document);

  await vscode.commands.executeCommand('blockViewer.openPanel');

  const model = await vscode.commands.executeCommand<any>(
    'blockViewer.parseCurrentFile'
  );

  assert.ok(model, 'parseCurrentFile should return a parsed model');
  assert.equal(model.blocks.length, 4, 'sample model should expose four blocks');
  assert.ok(
    model.connections.some(
      (connection: { kind: string; label?: string }) =>
        connection.kind === 'repeated' &&
        connection.label === 'blocks × num_layers'
    ),
    'sample model should expose the repeated ModuleList connection'
  );
}
