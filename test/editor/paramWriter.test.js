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
const paramWriter_1 = require("../../src/editor/paramWriter");
const blockParser_1 = require("../../src/parser/blockParser");
const samplePath = path.resolve(__dirname, '../../samples/sample_model.py');
(0, vitest_1.describe)('paramWriter', () => {
    (0, vitest_1.test)('updates a numeric literal parameter and preserves parser validity', async () => {
        const source = await fs.readFile(samplePath, 'utf8');
        const model = await (0, blockParser_1.parseBlocks)(source, samplePath);
        const transformer = model.blocks.find((block) => block.className === 'TransformerBlock');
        const dropout = transformer?.params.find((param) => param.name === 'dropout');
        (0, vitest_1.expect)(dropout).toBeDefined();
        const validation = (0, paramWriter_1.validateParamUpdate)(dropout, '0.2');
        (0, vitest_1.expect)(validation).toEqual({ ok: true, replacement: '0.2' });
        const updatedSource = (0, paramWriter_1.applyTextReplacement)(source, dropout.valueRange, validation.ok ? validation.replacement : '');
        const updatedModel = await (0, blockParser_1.parseBlocks)(updatedSource, samplePath);
        const updatedDropout = updatedModel.blocks
            .find((block) => block.className === 'TransformerBlock')
            ?.params.find((param) => param.name === 'dropout');
        (0, vitest_1.expect)(updatedDropout?.currentValue).toBe('0.2');
    });
    (0, vitest_1.test)('rejects type-incompatible updates', async () => {
        const source = await fs.readFile(samplePath, 'utf8');
        const model = await (0, blockParser_1.parseBlocks)(source, samplePath);
        const transformer = model.blocks.find((block) => block.className === 'TransformerBlock');
        const dropout = transformer?.params.find((param) => param.name === 'dropout');
        (0, vitest_1.expect)((0, paramWriter_1.validateParamUpdate)(dropout, 'hello')).toEqual({
            ok: false,
            message: 'Parameter "dropout" expects a numeric literal.',
        });
    });
    (0, vitest_1.test)('extracts the exact source text for a parameter literal range', async () => {
        const source = await fs.readFile(samplePath, 'utf8');
        const model = await (0, blockParser_1.parseBlocks)(source, samplePath);
        const vocabSize = model.blocks
            .find((block) => block.className === 'GPTModel')
            ?.params.find((param) => param.name === 'vocab_size');
        (0, vitest_1.expect)((0, paramWriter_1.extractRangeText)(source, vocabSize.valueRange)).toBe('50257');
    });
});
//# sourceMappingURL=paramWriter.test.js.map