#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as core from './index.mjs';

export const PROTOCOL_VERSION = '2024-11-05';
const country = { type: 'string', description: 'Country code (DE, AT, CH, FR, NO, SE, DK, NL, ES, PL) or bidding zone (DE-LU, NO1, NO2, DK1, DK2, SE3, etc.)' };
export const TOOLS = [
  { name: 'get_grid_mix', description: 'Generation mix (MW), renewable share and CO2 intensity (g/kWh) for a country. live=true asks Energy-Charts/SMARD; otherwise, or when live fails (fallback=true), the answer is an illustrative typical-day seed profile, not a measurement.', inputSchema: { type: 'object', properties: { country, live: { type: 'boolean' }, hour: { type: 'integer', minimum: 0, maximum: 23, description: 'UTC hour of the seed profile (default: current UTC hour)' } }, required: ['country'] } },
  { name: 'get_spot_prices', description: 'Day-ahead spot prices in EUR/MWh for a bidding zone. live=true asks Energy-Charts; otherwise, or when live fails (fallback=true), an illustrative typical-day seed curve (UTC hours).', inputSchema: { type: 'object', properties: { zone: country, live: { type: 'boolean' } }, required: ['zone'] } },
  { name: 'optimal_window', description: 'Best contiguous smart-charging window over the typical-day seed profile (illustrative, not a forecast). Hours are UTC and the window may wrap midnight.', inputSchema: { type: 'object', properties: { country, durationHours: { type: 'integer', minimum: 1, maximum: 24 }, mode: { enum: ['greenest', 'cheapest', 'balanced'] } }, required: ['country'] } },
  { name: 'chargers_near', description: 'Sample fast-charging hubs near a coordinate from the bundled illustrative seed (approximate locations, not a verified registry).', inputSchema: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, radiusKm: { type: 'number' }, minKw: { type: 'number' } }, required: ['lat', 'lng'] } },
];

async function callTool(name, args) {
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
  switch (name) {
    case 'get_grid_mix': return core.getGridMix(a.country, { live: !!a.live, hour: a.hour ?? undefined });
    case 'get_spot_prices': return core.getSpotPrices(a.zone, { live: !!a.live });
    case 'optimal_window': return core.optimalWindow(a.country, { durationHours: a.durationHours ?? 3, mode: a.mode ?? 'greenest' });
    case 'chargers_near': return core.chargersNear(a.lat, a.lng, { radiusKm: a.radiusKm ?? 25, minKw: a.minKw ?? 50 });
    default: throw new core.EnergyGridError(`unknown tool ${name}`, 'unknown_tool', 404);
  }
}

/** Handle one JSON-RPC message; returns response object or null for notifications. */
export async function handle(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } };
  }
  const { id, method, params } = msg;
  const isNote = id === undefined || id === null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  try {
    switch (method) {
      case 'initialize': return ok({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'open-energy-grid', version: core.VERSION } });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        if (!TOOLS.some((t) => t.name === params?.name)) return err(-32602, `unknown tool: ${core.printable(params?.name)}`);
        try {
          const r = await callTool(params.name, params.arguments);
          return ok({ content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] });
        } catch (e) { return ok({ isError: true, content: [{ type: 'text', text: e.message }] }); }
      }
      default: return isNote ? null : err(-32601, `method not found: ${core.printable(method)}`);
    }
  } catch (e) { return err(-32603, e.message); }
}

export function startStdio(input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n'); }
    const r = await handle(msg);
    if (r) output.write(JSON.stringify(r) + '\n');
  });
  return new Promise((res) => rl.on('close', res));
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) startStdio();
