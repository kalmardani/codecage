#!/usr/bin/env node
// Entry point.
import { main } from '../src/cli.js';

const code = await main(process.argv.slice(2));
process.exitCode = code;
