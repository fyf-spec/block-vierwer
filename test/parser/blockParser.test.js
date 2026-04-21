"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const vitest_1 = require("vitest");
const blockParser_1 = require("../../src/parser/blockParser");
const samplePath = path.resolve(__dirname, '../../samples/sample_model.py');
const unsupportedPath = path.resolve(__dirname, '../fixtures/unsupported_patterns.py');
(0, vitest_1.describe)('parseBlocks', () => {
    (0, vitest_1.test)('parses the sample transformer model into four blocks', async () => {
        const source = await fs.readFile(samplePath, 'utf8');
        const model = await (0, blockParser_1.parseBlocks)(source, samplePath);
        (0, vitest_1.expect)(model.blocks).toHaveLength(4);
        (0, vitest_1.expect)(model.diagnostics).toHaveLength(0);
        const transformer = model.blocks.find((block) => block.className === 'TransformerBlock');
        (0, vitest_1.expect)(transformer).toBeDefined();
        (0, vitest_1.expect)(transformer?.subModules.map((module) => module.name)).toEqual(vitest_1.expect.arrayContaining(['attention', 'ffn', 'ln1', 'ln2']));
        const repeatedConnection = model.connections.find((connection) => connection.kind === 'repeated' &&
            connection.label === 'blocks × num_layers');
        (0, vitest_1.expect)(repeatedConnection).toBeDefined();
        (0, vitest_1.expect)(transformer?.forwardFlow).toEqual(vitest_1.expect.arrayContaining([
            vitest_1.expect.objectContaining({ to: 'attention' }),
            vitest_1.expect.objectContaining({ to: 'ffn' }),
            vitest_1.expect.objectContaining({ op: 'add', to: 'residual_1' }),
        ]));
    });
    (0, vitest_1.test)('emits diagnostics for unsupported dynamic patterns without crashing', async () => {
        const source = await fs.readFile(unsupportedPath, 'utf8');
        const model = await (0, blockParser_1.parseBlocks)(source, unsupportedPath);
        (0, vitest_1.expect)(model.blocks).toHaveLength(1);
        (0, vitest_1.expect)(model.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(vitest_1.expect.arrayContaining([
            'unsupported-dynamic-submodule-container',
            'unsupported-init-control-flow',
            'unsupported-forward-control-flow',
            'unsupported-dynamic-call',
        ]));
    });
});
//# sourceMappingURL=blockParser.test.js.map