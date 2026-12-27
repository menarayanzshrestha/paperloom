import { barcode } from '../../src/plugins/barcode.js';
import { qr } from '../../src/plugins/qr.js';
import { svg } from '../../src/plugins/svg.js';
import type { CreateOptions } from '../../src/index.js';
import { fonts } from './fonts.js';
export const options: CreateOptions = { fonts, plugins: [qr(), barcode(), svg()] };
