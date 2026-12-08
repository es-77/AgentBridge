#!/usr/bin/env node
// Prints the local token that extra Claude sessions use to join the hub (server/.bridge-token, created on first run).
// The extension itself needs no token.
import { getToken, TOKEN_FILE, PORT } from './config.js';
console.log(getToken());
console.error(`(stored in ${TOKEN_FILE}; port ${PORT})`);
