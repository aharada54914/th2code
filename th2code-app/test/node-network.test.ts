import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const preload = new URL("../scripts/node-network-preload.mjs", import.meta.url);
const imports = `
	import dns from 'node:dns';
	import {lookup} from 'node:dns/promises';
	import http from 'node:http';
	import {get,request} from 'node:https';
	import net from 'node:net';
	import tls from 'node:tls';
`;

// Replace underlying functions before the observer loads, even for controls.
// No actual resolver, socket or provider is used by either process.
const offline = `
	import dns from 'node:dns';
	import http from 'node:http';
	import https from 'node:https';
	import net from 'node:net';
	import tls from 'node:tls';
	const stub = () => "offline";
	globalThis.fetch = stub;
	dns.lookup = dns.promises.lookup = stub;
	http.request = http.get = https.request = https.get = stub;
	net.connect = net.createConnection = net.Socket.prototype.connect = tls.connect = stub;
`;

function probe(code: string, nested = false) {
	const dir = mkdtempSync(join(tmpdir(), "th2-node-network-"));
	try {
		const log = join(dir, "events");
		const stub = join(dir, "offline.mjs");
		writeFileSync(stub, offline);
		const args = ["--input-type=module", "-e", imports + code];
		const child = `
			import {spawnSync} from "node:child_process";
			const result = spawnSync(process.execPath, ${JSON.stringify(args)}, {stdio:"inherit"});
			if(result.status !== 1) process.exitCode = 2;
		`;
		const result = spawnSync(
			process.execPath,
			nested ? ["--input-type=module", "-e", child] : args,
			{
				encoding: "utf8",
				timeout: 10000,
				env: {
					NODE_OPTIONS: `--import=${pathToFileURL(stub)} --import=${preload}`,
					TH2_TEST_NODE_NETWORK: log,
				},
			},
		);
		assert.ifError(result.error);
		assert.equal(result.stdout + result.stderr, "");
		const events = readFileSync(log, "utf8").trim().split("\n");
		assert.deepEqual(
			events.splice(0, nested ? 2 : 1),
			nested ? ["loaded", "loaded"] : ["loaded"],
		);
		assert.equal(
			result.status,
			!nested && events.some((e) => e.endsWith(":t3")) ? 1 : 0,
		);
		const check = spawnSync(
			process.execPath,
			[
				fileURLToPath(
					new URL("../scripts/check-node-network.mjs", import.meta.url),
				),
				log,
				nested ? "2" : "1",
			],
			{ encoding: "utf8", env: {} },
		);
		assert.ifError(check.error);
		if (events.some((e) => e.endsWith(":t3"))) {
			assert.equal(check.status, 1);
			assert.match(check.stderr, /T3 network attempt/);
		} else assert.equal(check.status, 0);
		return events;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("Node probe rejects T3 before DNS, HTTP(S), net or TLS dispatch", () => {
	const events = probe(`
		for (const attempt of [
			() => dns.lookup('T3.CODE.'),
			() => lookup('ingest.t3.codes'),
			() => http.request({hostname:'t3.chat'}),
			() => http.get('http://%74%33.gg/private'),
			() => get(new URL('https://user:secret@T3.TOOLS.:443/path')),
			() => request({host:'t3code.app'}),
			() => net.connect(80,'t3code.com'),
			() => net.createConnection({host:'relay.t3code.dev'}),
			() => new net.Socket().connect({host:'t3.codes'}),
			() => tls.connect({host:'127.0.0.1',servername:'t3.codes'}),
			() => tls.connect(443,'t3.codes'),
		]) {
			try { attempt(); } catch (e) {
				if (e.message === 'T3 network attempt') continue;
			}
			process.exit(2);
		}
	`);
	assert.deepEqual(
		events,
		[
			"dns",
			"dns",
			"http",
			"http",
			"https",
			"https",
			"net",
			"net",
			"net",
			"tls",
			"tls",
		].map((k) => k + ":t3"),
	);
});

test("Node probe ignores path, credentials, query, unrelated hosts and socket paths", () => {
	const events = probe(`
		for (const value of [
			get('https://t3.chat:secret@provider.invalid/t3.codes?token=t3.tools'),
			http.request({host:'nott3.codes',path:'/t3.codes'}),
			dns.lookup('t3.gg.example.com'),
			net.connect('/tmp/t3.codes'),
			tls.connect(443,'provider.invalid'),
		]) if (value !== 'offline') process.exit(2);
	`);
	assert.deepEqual(events, [
		"https:other",
		"http:other",
		"dns:other",
		"net:other",
		"tls:other",
	]);
});

test("inherited Node probe exposes a T3 attempt even when parent ignores child failure", () => {
	const events = probe(`try { dns.lookup('t3.codes'); } catch {}`, true);
	assert.deepEqual(events, ["dns:t3"]);
});

test("T3 shared-service routes include requests, options and fetch without blocking unrelated users", () => {
	const events = probe(`
		for (const attempt of [
			() => get('https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/provider/model-manifest.json'),
			() => request({ hostname:'registry.npmjs.org', path:'/t3/latest' }),
			() => http.get('http://github.com/', {path:'/pingdotgg/t3code/releases'}),
			() => fetch(new Request('https://api.github.com/repos/pingdotgg/t3code/releases')),
			() => fetch('https://ingest.t3.codes/batch/'),
		]) {
			try { attempt(); } catch (e) {
				if (e.message === 'T3 network attempt') continue;
			}
			process.exit(2);
		}
		for (const value of [
			get('https://github.com/pingdotgg/t3code-other/releases'),
			request({hostname:'registry.npmjs.org',path:'/t3-other/latest'}),
			fetch('https://raw.githubusercontent.com/another/t3code/main/x'),
			get('https://github.com/pingdotgg/t3code', {path:'/another/repo'}),
			dns.lookup('api.github.com'),
		]) if(value !== "offline") process.exit(2);
	`);
	assert.deepEqual(events, [
		"https:t3","https:t3","http:t3","https:t3","https:t3",
		"https:other","https:other","https:other","https:other","dns:other",
	]);
});
