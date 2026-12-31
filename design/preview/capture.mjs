#!/usr/bin/env node
/**
 * Capture the kit preview, the Play feature graphic and the store-screenshot
 * frames with the INSTALLED Chrome, headless, over the DevTools protocol.
 *
 *     node design/preview/capture.mjs                 # preview sheet, both themes
 *     node design/preview/capture.mjs --target feature
 *     node design/preview/capture.mjs --target frames  # writes to an ignored out/
 *
 * Why not a downloaded browser: this project's rules forbid installing one
 * (no `playwright install`, no bundled Chromium), and the preview needs no
 * logins anyway — it is a local file. The installed Chrome is the browser the
 * contributors already have.
 *
 * Why the DevTools protocol rather than `--screenshot` and `--window-size`:
 * measured on this host, `--window-size=390,844` produces a **500x844** frame,
 * because Chrome clamps the flag at a 500-pixel floor and then subtracts
 * window chrome. A capture whose dimensions were assumed rather than set is not
 * evidence of anything, so the viewport is set through
 * `Emulation.setDeviceMetricsOverride`, which also controls devicePixelRatio —
 * which the flag cannot.
 *
 * Chrome is launched with `--use-mock-keychain --password-store=basic` because
 * a throwaway profile under a scratch HOME has no keychain, and without those
 * flags macOS raises a "Keychain Not Found" dialog ON THE OPERATOR'S SCREEN,
 * once per launch, from a process the contributor never sees.
 */

import { execFile, execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import {
	alphaTool,
	compareFramesAsync,
	STRAY_PIXELS,
} from "./frame-difference.mjs";

const execFileAsync = promisify(execFile);

import { createDiagnostics, fontHashes, rendererFacts, rendererLine, retainSafely } from "./capture-diagnostics.mjs";

const here = new URL(".", import.meta.url);
const root = new URL("../", here); // design/
const repoRoot = new URL("../../", here);

/* Where a preview gets put is the SESSION's scratch when one is set, and the
 * system temp otherwise. Never the repository: a stray profile directory in a
 * worktree is the kind of thing that ends up in a commit.
 *
 * The directory carries this process's pid so two runs in one session cannot
 * delete each other's tree on exit — the same per-pid convention the icon
 * generator uses. */
const scratchBase = process.env.LOCAL_OPERATOR_SCRATCHPAD ?? process.env.TMPDIR ?? "/tmp";
const scratch = `${scratchBase.replace(/\/$/, "")}/lo-mobile-capture-${process.pid}`;

const arg = (name, fallback = null) => {
	const i = process.argv.indexOf(`--${name}`);
	return i === -1 ? fallback : (process.argv[i + 1] ?? true);
};

/** Injected into every preview capture: animations and transitions disabled.
 *
 * Why this is required rather than cosmetic. The sheet draws real animated
 * affordances (the streaming shimmer, the working-line spinner), and a still of
 * an animation has NO fixed phase — the committed frames differed from run to
 * run from the moment the capture reached the sections that animate, which is
 * why `--check` failed on the two full-height sheets while the 844-tall
 * viewport frames (header, grounds, ink — nothing animated) matched byte for
 * byte. Disabling them makes each still the RESTING frame of every animation,
 * which is also exactly what the reduced-motion contract renders, so the
 * committed artefact is one a reader can compare against. */
const FREEZE_CSS = `*, *::before, *::after {
	animation: none !important;
	transition: none !important;
}`;

/* `--probe <selector>` prints each match's box and computed background. See the
 * use in `openPage` for why a capture tool needs this. */
const probe = arg("probe", null);
/* `--check` re-renders every committed capture and compares it with the file in
 * the tree instead of writing. See the block above `save()`. */
const check = process.argv.includes("--check");
/* `--keep-scratch` leaves the per-run scratch tree (the verify copies and any
 * frames rendered in check mode) in place for inspection instead of deleting it. */
const keepScratch = process.argv.includes("--keep-scratch");

/* `--check` with no explicit target checks EVERY target, and that default is the
 * point rather than a convenience. The documented gate is
 * `node design/preview/capture.mjs --check`, and while it defaulted to
 * `--target preview` it verified four of the five captures this repository
 * commits — the Play feature graphic was silently outside its scope, so a reader
 * of `design/README.md` was told five were covered and four were. A gate whose
 * default scope is narrower than its documentation is the same defect as a gate
 * that cannot fail, one layer up. Generation keeps its narrower default: writing
 * the sheet is the common case, and the feature graphic and the frames are
 * rendered deliberately. */
/* `--save-rendered <dir>` copies freshly rendered (and alpha-stripped) captures
 * into `<dir>` even in `--check` mode so CI can upload them as review artifacts
 * without launching a duplicate render pass. */
const saveRenderedDir = arg("save-rendered", null);
/* `--workers <N>` controls parallel CDP tab + ImageMagick verification for the
 * 26 store listing frames (default 4). */
const workersArg = Number(arg("workers", "4"));
const workers = Number.isInteger(workersArg) && workersArg >= 1 ? workersArg : 4;

const explicitTarget = arg("target", null);
const target = explicitTarget ?? (check ? "all" : "preview");
const targets = new Set(
	target === "all"
		? ["preview", "feature", "frames"]
		: String(target)
				.split(",")
				.map((item) => item.trim())
				.filter(Boolean),
);

/* ---- Chrome ------------------------------------------------------------ */

const CHROME_CANDIDATES = [
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"google-chrome",
	"chromium",
	"chromium-browser",
];

const findChrome = () => {
	for (const c of CHROME_CANDIDATES) {
		if (c.includes("/") && existsSync(c)) return c;
		try {
			execFileSync("command", ["-v", c], { shell: "/bin/sh", stdio: "ignore" });
			return c;
		} catch {
			/* try the next */
		}
	}
	return null;
};

/* `CHROME` wins over the candidate list, and it is ONE variable for both the
 * presence check and the launch. The design-kit job points it at a copy of the
 * runner's Chrome taken at job start, because GoogleUpdater replaces
 * /Applications/Google Chrome.app mid-job (two passes of one run rendered with
 * 156.0.8078.80 and 157.0.8103.80); a launch that quietly fell back to the
 * /Applications bundle would reopen exactly that hole. */
const chrome = process.env.CHROME || findChrome();
if (!chrome) {
	console.error(
		"No Chrome or Chromium found. Install Google Chrome, or pass a path in CHROME=…\n" +
			"Checked:\n" +
			CHROME_CANDIDATES.map((c) => `  ${c}`).join("\n"),
	);
	process.exit(1);
}

/* A profile name unique to this run, so the teardown sweep can only ever match
 * this script's own Chrome — never a browser the operator is using. */
const profile = `${scratch}/profile-${process.pid}-${Date.now()}`;
mkdirSync(profile, { recursive: true });

const proc = spawn(
	chrome,
	[
		"--headless=new",
		`--user-data-dir=${profile}`,
		"--remote-debugging-port=0",
		"--use-mock-keychain",
		"--password-store=basic",
		"--no-first-run",
		"--no-default-browser-check",
		"--hide-scrollbars",
		"--force-color-profile=srgb",
		"about:blank",
	],
	{ stdio: "ignore" },
);

const waitFor = async (fn, { tries = 100, ms = 200 } = {}) => {
	for (let i = 0; i < tries; i++) {
		const v = await fn();
		if (v) return v;
		await new Promise((r) => setTimeout(r, ms));
	}
	return null;
};

const portFile = `${profile}/DevToolsActivePort`;
const portLine = await waitFor(async () =>
	existsSync(portFile) && readFileSync(portFile, "utf8").split("\n")[0].trim()
		? readFileSync(portFile, "utf8").split("\n")[0].trim()
		: null,
);
if (!portLine) {
	console.error("Chrome did not report a DevTools port");
	proc.kill("SIGKILL");
	process.exit(1);
}

const listTargets = async () =>
	await (await fetch(`http://127.0.0.1:${portLine}/json/list`)).json();

const page = await waitFor(async () => {
	try {
		return (await listTargets()).find((t) => t.type === "page") ?? null;
	} catch {
		return null;
	}
});
if (!page) {
	console.error("no page target from Chrome");
	proc.kill("SIGKILL");
	process.exit(1);
}

/* ---- a minimal CDP client --------------------------------------------- */

const openCdpSocket = async (webSocketUrl) => {
	const socket = new WebSocket(webSocketUrl);
	await new Promise((res, rej) => {
		socket.addEventListener("open", res, { once: true });
		socket.addEventListener("error", rej, { once: true });
	});
	let nextId = 1;
	const pending = new Map();
	const events = new Map();
	socket.addEventListener("message", (ev) => {
		const msg = JSON.parse(ev.data);
		if (msg.id !== undefined) {
			const p = pending.get(msg.id);
			if (!p) return;
			pending.delete(msg.id);
			if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
			else p.resolve(msg.result);
			return;
		}
		const waiters = events.get(msg.method);
		if (waiters) {
			events.delete(msg.method);
			for (const w of waiters) w(msg.params);
		}
	});
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const id = nextId++;
			pending.set(id, { resolve, reject });
			socket.send(JSON.stringify({ id, method, params }));
		});
	const onEvent = (method) =>
		new Promise((resolve) => {
			const list = events.get(method) ?? [];
			list.push(resolve);
			events.set(method, list);
		});
	return {
		send,
		onEvent,
		close: () => socket.close(),
	};
};

const primarySession = await openCdpSocket(page.webSocketDebuggerUrl);
await primarySession.send("Page.enable");
await primarySession.send("Runtime.enable");

/* Browser-target SystemInfo is not available on the page socket. Read it through
 * a separate, bounded diagnostic connection; never change renderer flags in an
 * attempt to make the existing gate pass. Unsupported facts remain absent. */
const versionInfo = await (
	await fetch(`http://127.0.0.1:${portLine}/json/version`, { signal: AbortSignal.timeout(5000) })
).json();
const browserFacts = async () => {
	const { webSocketDebuggerUrl } = versionInfo;
	const socket = new WebSocket(webSocketDebuggerUrl);
	try {
		return await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("Diagnostic metadata timed out")), 5000);
			const answers = {};
			socket.addEventListener("open", () => {
				socket.send(JSON.stringify({ id: 1, method: "Browser.getVersion" }));
				socket.send(JSON.stringify({ id: 2, method: "SystemInfo.getInfo" }));
			});
			socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Diagnostic metadata unavailable")); });
			socket.addEventListener("message", (event) => {
				const message = JSON.parse(event.data);
				if (![1, 2].includes(message.id)) return;
				answers[message.id] = message.result ?? {};
				if (Object.keys(answers).length === 2) {
					clearTimeout(timer);
					resolve(rendererFacts(answers[1], answers[2]));
				}
			});
		});
	} finally {
		socket.close();
	}
};
/* Every `--check` names the renderer that produced its verdict, diagnostics dir
 * or not: a stale frame is only interpretable next to the Chrome that rendered
 * it (13 of 78 design-kit runs failed on one stroke edge while the job's Chrome
 * changed version between passes). Observational only — an unreadable answer
 * prints "unavailable" and the verdict below is untouched. */
const renderer = check ? await browserFacts().catch(() => ({ unavailable: true })) : null;
if (check) console.log(rendererLine(renderer));
let retainListing = null;
if (check && process.env.CAPTURE_DIAGNOSTICS_DIR) {
	try {
		const invocation = targets.size === 1 && targets.has("frames") ? "frames" : "all";
		retainListing = createDiagnostics({
			directory: process.env.CAPTURE_DIAGNOSTICS_DIR,
			invocation,
			renderer,
			fonts: fontHashes(new URL("fonts/", root).pathname),
			makeDifference: (fresh, reference, output) => execFileSync(alphaTool(), [
				fresh, reference, "-alpha", "off", "-compose", "difference", "-composite", `PNG24:${output}`,
			], { stdio: "pipe" }),
		});
	} catch {
		// Evidence collection must not replace or mask the existing gate verdict.
		console.warn("listing diagnostics: renderer metadata unavailable");
	}
}
const retainEvidence = (listing, fresh, reference, metrics) => {
	if (listing) retainSafely(retainListing, { ...listing, fresh, reference, metrics });
};

/** Load a local file at a phone viewport, settle, and return a page object with
 * `shot()` for capturing. `settle` exists because a font that swaps in after
 * the load event changes the metrics: capturing on loadEventFired alone gives a
 * frame with the fallback face, which is a still nobody would sign off. */
const openPageOn = async (session, {
	file,
	width,
	height,
	dpr,
	theme = null,
	extraCss = "",
	query = null,
}) => {
	const { send, onEvent } = session;
	await send("Emulation.setDeviceMetricsOverride", {
		width,
		height,
		deviceScaleFactor: dpr,
		mobile: true,
		screenWidth: width,
		screenHeight: height,
	});
	/* The template reads its own frame from the query string: the caption and the
	 * capture's path are DATA (`design/store-screenshots/frames.json`), so a frame
	 * is re-rendered by passing them, never by editing this file — and never by
	 * pasting base64 into it. `URLSearchParams` does the escaping, because a
	 * headline carries spaces and punctuation. */
	const params = new URLSearchParams();
	if (theme) params.set("theme", theme);
	for (const [name, value] of Object.entries(query ?? {})) params.set(name, value);
	const url = `file://${new URL(file, repoRoot).pathname}${params.size ? `?${params}` : ""}`;
	const loaded = onEvent("Page.loadEventFired");
	await send("Page.navigate", { url });
	await loaded;
	await new Promise((r) => setTimeout(r, 400));
	/* The theme is chosen by the page itself, from the query string, so it is
	 * applied before the first paint. Setting it here instead — after the load
	 * event — is what produced two byte-identical "dark" and "light" captures:
	 * the class landed, but the frame had already been painted from the default
	 * theme, and the page never repainted before the screenshot. */
	if (extraCss)
		await send("Runtime.evaluate", {
			expression: `(() => { const s=document.createElement("style"); s.textContent=${JSON.stringify(extraCss)}; document.head.append(s); })()`,
		});
	/* Wait for fonts and for layout to be quiet, then measure. Two frames of
		 * rAF after fonts.ready is the cheap version of "the page has stopped
		 * moving"; a fixed sleep is what produces a half-drawn capture on a
		 * loaded machine. */
	await send("Runtime.evaluate", {
		expression: "document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))",
		awaitPromise: true,
	});
	const { result } = await send("Runtime.evaluate", {
		expression:
			"JSON.stringify({ h: document.documentElement.scrollHeight, w: document.documentElement.scrollWidth })",
		returnByValue: true,
	});
	/* What the page actually resolved, printed with every capture. A capture that
	 * silently ignored the theme it was asked for is exactly the failure this
	 * script already shipped once (two byte-identical "dark" and "light" files),
	 * and a byte count does not reveal it. This does. */
	const { result: state } = await send("Runtime.evaluate", {
		expression:
			'JSON.stringify({ url: location.href, cls: document.documentElement.className, canvas: getComputedStyle(document.documentElement).getPropertyValue("--lo-canvas").trim(), font: getComputedStyle(document.body).fontFamily })',
		returnByValue: true,
	});
	/* `--probe <selector>` prints each match's box and its computed background,
	 * so a sheet that renders the wrong thing is diagnosed by a NUMBER rather
	 * than by squinting at a PNG: the motion meters in this kit's first sheet
	 * drew as bare tracks, and "the bars look dark" took three crops to turn
	 * into "the fill is not being painted". */
	if (probe) {
		const { result: probed } = await send("Runtime.evaluate", {
			expression: `JSON.stringify([...document.querySelectorAll(${JSON.stringify(probe)})].map((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return { tag: el.className, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bg: s.backgroundColor, display: s.display }; }))`,
			returnByValue: true,
		});
		console.log(`  probe ${probe}:`);
		for (const m of JSON.parse(probed.value))
			console.log(`    ${m.tag} @${m.x},${m.y} ${m.w}x${m.h} bg ${m.bg} (${m.display})`);
	}
	return {
		state: JSON.parse(state.value),
		metrics: JSON.parse(result.value),
		/* Run an expression in the page and get its value back. The store-frame
		 * render uses it to prove the capture it points at actually loaded (a wrong
		 * path is a broken image, and a broken image in a slot is a plausible-
		 * looking blank at exactly the right size). */
		evaluate: async (expression) => {
			const { result: out } = await send("Runtime.evaluate", {
				expression,
				awaitPromise: true,
				returnByValue: true,
			});
			return out.value;
		},
		/* Grow the emulated viewport to the document's own height and capture THAT,
		 * instead of asking for a beyond-viewport clip.
		 *
		 * The clip path is not reproducible: the same page captured twice with
		 * `captureBeyondViewport: true` at a 15003-pixel height came back
		 * byte-identical on one run and different on the next, because Chrome tiles
		 * a very tall capture and the tile boundaries land differently run to run.
		 * A committed artefact whose bytes cannot be reproduced cannot be checked,
		 * which is what made the new `--check` fail on whichever of the two full
		 * sheets happened to differ that run. A single-tile viewport capture at the
		 * full height is deterministic, and this sheet uses no `vh` units, so a tall
		 * viewport changes nothing about the layout. */
		resize: async (height) => {
			await send("Emulation.setDeviceMetricsOverride", {
				width,
				height,
				deviceScaleFactor: dpr,
				mobile: true,
				screenWidth: width,
				screenHeight: height,
			});
			await send("Runtime.evaluate", {
				expression:
					"new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
				awaitPromise: true,
			});
		},
		shot: async ({ clip = null } = {}) => {
			const { data } = await send("Page.captureScreenshot", {
				format: "png",
				captureBeyondViewport: Boolean(clip),
				...(clip ? { clip: { ...clip, scale: 1 } } : {}),
			});
			return Buffer.from(data, "base64");
		},
	};
};

const openPage = (opts) => openPageOn(primarySession, opts);

/* ---- 1. fonts, when the sibling checkouts are present ------------------ */

/* The sheet wants the REAL typefaces — a preview rendered in the fallback face
 * cannot be used to judge the type scale, which is half of what this sheet is
 * for. The woff2 files live in the site repository, so this writes a local,
 * gitignored @font-face sheet when it can find them and silently skips when it
 * cannot. Nothing is downloaded: the app bundles its own fonts, and a preview
 * that fetched a font from a CDN would be a different rendering from the app's. */
const FONT_DIRS = [
	`${process.env.HOME}/local-operator-site/public/fonts`,
	`${process.env.HOME}/local-operator-ui/public/fonts`,
];
const fontDir = FONT_DIRS.find((d) => existsSync(d));
const fontCssPath = new URL("fonts.local.css", here).pathname;
if (fontDir && !existsSync(fontCssPath)) {
	const face = (family, file, weight) =>
		existsSync(`${fontDir}/${file}`)
			? `@font-face { font-family: "${family}"; src: url("file://${fontDir}/${file}") format("woff2"); font-weight: ${weight}; font-display: block; }\n`
			: "";
	writeFileSync(
		fontCssPath,
		"/* Written by design/preview/capture.mjs, gitignored. Not part of the kit:\n" +
			" * it points @font-face at the sibling site checkout's woff2 files so the\n" +
			" * preview renders the shipped typefaces. Absent in CI, where the page\n" +
			" * falls back to the platform face exactly as the app does. */\n" +
			face("Figtree Variable", "figtree-5.3.0-latin.woff2", "300 900") +
			face("JetBrains Mono Variable", "jetbrains-mono-5.3.0-latin.woff2", "100 800"),
	);
	console.log(`preview fonts: using ${fontDir}`);
} else if (!fontDir) {
	console.log("preview fonts: no sibling checkout found, rendering with the fallback face");
}

/* ---- 2. the kit sheet -------------------------------------------------- */

/* ---- committed-output verification -------------------------------------
 *
 * `--check` re-renders every committed capture and compares it with the file in
 * the tree, so the previews and the Play feature graphic have the same kind of
 * gate the icons have. Without it, these five PNGs were committed artefacts
 * with no way to tell whether they still matched their source page — the exact
 * shape of the round-1 MAJOR on `build-icons.mjs --check`.
 *
 * Comparison is BYTE-level first. Chrome's encoder is deterministic for the
 * same page, viewport and flags, so a byte match is the common case; where bytes
 * differ, the images are decoded and compared pixel-by-pixel, and the output
 * says which of the two comparisons passed. A missing decoder is a FAILURE,
 * never a pass, because "could not prove it differs" and "it differs" must not
 * look the same in a log.
 *
 * The listing frames take their per-pixel tolerance from `frames.json`, per
 * surface (`compareFuzz`; absent means zero), and the values there are measured.
 * Zero tolerance does not hold on a runner for ANY of the three surfaces: on the
 * Chrome 156 runner, re-rendering against frames committed from Chrome 155, the
 * iPhone set differed in 573-790 pixels, Play in 232-327, and the iPad set —
 * whose capture is the one scaled down into a smaller slot (2048 px into 1400) —
 * in 9,026-47,479. A single global 2% hid that: it was looser than any of them
 * needed and told a reader nothing. The largest channel difference on any frame
 * was 2/255 (0.78%), so 1% — 2.5 levels — is the smallest whole percent that
 * covers the measured drift, and each surface carries it in `frames.json` rather
 * than sharing a constant: a surface that needs more raises only its own value,
 * with the run that moved it. The log prints, per frame, the count at zero
 * tolerance and the largest channel difference, so both numbers can be re-derived
 * rather than trusted. A caption, font or template change is far outside any of
 * these: a one-pixel shift of the whole frame is 157,129 differing pixels and a
 * one-word caption edit about 10,000, against a few hundred from the encoder.
 *
 * Every pixel comparison prints BOTH counts: the pixels past the surface's
 * tolerance (the pass/fail rule) and the pixels that differ at zero tolerance
 * with the worst channel difference beside them (what the tolerance absorbed —
 * zero when it was not needed). One number alone cannot say whether a tolerance
 * was load-bearing, which is how a blanket 2% ended up over 17 frames whose need
 * had never been measured (review round 1, finding 2).
 */

/* The comparison primitives live in `frame-difference.mjs` so their arithmetic
 * can be tested against a real decoder without launching Chrome — the count they
 * return is a claim in this script's log, and a wrong one is worse than none.
 * `STRAY_PIXELS` travels with them for the same reason: the allowance and the
 * measured evidence for it belong beside the number they qualify. */

/* The list `stale()` fills and the closing summary counts. It is declared here,
 * above its only writer, because it is the one binding whose absence is silent on
 * a clean tree: every passing run never reaches `stale()`, so a missing
 * declaration only throws on the FIRST stale frame — after that frame's own line
 * has been printed, which reads like a gate that worked but leaves the summary
 * unprinted, the rest of the set unchecked and Chrome un-reaped (round 3; the
 * reason `scripts/design/capture-check.test.ts` drives the stale path for real). */
const failures = [];
const stale = (path, why) => {
	console.error(`stale: ${path} — ${why}`);
	failures.push(path);
	process.exitCode = 1;
};

let freshSeq = 0;

/** In generation mode: write. In `--check`: compare against the committed file
 * and report the strongest comparison that passed. `fuzz` is the surface's own
 * tolerance, passed by the caller from `frames.json`. */
const save = async (pngBuffer, outPath, { reencode = null, fuzz = 0, listing = null, log = console.log } = {}) => {
	const name = outPath.split("/").pop();
	if (!check) {
		writeFileSync(outPath, pngBuffer);
		previewTargets.push(outPath);
		if (reencode) await reencode(outPath);
		if (saveRenderedDir) {
			mkdirSync(saveRenderedDir, { recursive: true });
			copyFileSync(outPath, `${saveRenderedDir}/${name}`);
		}
		return;
	}
	/* Monotonic prefix avoids filename collisions when parallel workers verify
	 * identically-named slugs across surfaces (`01-session-transcript.png`). */
	const fresh = `${scratchVerify}/${++freshSeq}-${name}`;
	writeFileSync(fresh, pngBuffer);
	if (reencode) await reencode(fresh);
	if (saveRenderedDir) {
		mkdirSync(saveRenderedDir, { recursive: true });
		copyFileSync(fresh, `${saveRenderedDir}/${name}`);
	}
	if (!existsSync(outPath)) return stale(outPath, "missing");
	if (readFileSync(fresh).equals(readFileSync(outPath))) {
		retainEvidence(listing, fresh, outPath, { strict: 0, beyondFuzz: 0, largest: 0, fuzz, stale: false });
		log(`  ${name}: byte-identical`);
		return verified.push(outPath);
	}
	/* Both counts, always. `strict` is the number of pixels that differ from the
	 * committed capture at zero tolerance; `differing` is the same count under the
	 * surface's fuzz, and is the pass/fail rule. Computed in ONE async ImageMagick
	 * pass so parallel workers never block each other. */
	const { strict, differing, spread: rawSpread } = await compareFramesAsync(fresh, outPath, fuzz);
	const spread = differing === 0 && strict === 0 ? 0 : rawSpread;
	const worst = Number.isFinite(spread) ? `; largest ${spread}/255` : "";
	retainEvidence(listing, fresh, outPath, {
		strict, beyondFuzz: differing, largest: spread, fuzz,
		stale: !(differing === 0 || (fuzz > 0 && Number.isFinite(differing) && differing > 0 && differing <= STRAY_PIXELS)),
	});
	if (differing === 0) {
		if (fuzz === 0) {
			log(
				`  ${name}: pixels identical (bytes differ — the encoder wrote different bytes for the same pixels)`,
			);
		} else if (strict === 0) {
			log(
				`  ${name}: pixels identical at zero tolerance as well as within the ${fuzz}% fuzz ` +
					"(bytes differ — the fuzz was not needed on this frame)",
			);
		} else if (Number.isFinite(strict)) {
			log(
				`  ${name}: pixels identical within the ${fuzz}% resampling fuzz — ` +
					`${strict} pixel(s) differ at zero tolerance${worst}, so the fuzz was load-bearing (bytes differ)`,
			);
		} else {
			log(
				`  ${name}: pixels identical within the ${fuzz}% resampling fuzz (bytes differ; ` +
					"the zero-tolerance count could not be made)",
			);
		}
		return verified.push(outPath);
	}
	if (fuzz > 0 && Number.isFinite(differing) && differing > 0 && differing <= STRAY_PIXELS) {
		log(
			`  ${name}: pixels identical within the ${fuzz}% fuzz except ${differing} isolated ` +
				`pixel(s)${worst} — inside the ${STRAY_PIXELS}-pixel encoder allowance (bytes differ)`,
		);
		return verified.push(outPath);
	}
	if (differing === null) {
		return stale(
			outPath,
			"no image decoder is installed, so the pixel comparison could not be made",
		);
	}
	if (differing === undefined) {
		return stale(
			outPath,
			"the pixel comparison itself failed (the decoder ran but produced no count)",
		);
	}
	stale(
		outPath,
		`does not match a fresh render of its own page (${differing} pixel(s) differ beyond ` +
			`${fuzz === 0 ? "zero tolerance" : `a ${fuzz}% fuzz`}` +
			`${fuzz === 0 || !Number.isFinite(strict) ? "" : `, ${strict} at zero tolerance`}${worst})`,
	);
};

const previewTargets = [];
const verified = [];
const scratchVerify = `${scratch}/verify`;
mkdirSync(scratchVerify, { recursive: true });

if (targets.has("preview")) {
	const outDir = new URL("../../docs/design/preview/", here).pathname;
	mkdirSync(outDir, { recursive: true });
	for (const theme of ["dark", "light"]) {
		const pagep = await openPage({
			file: "design/preview/index.html",
			width: 390,
			height: 844,
			dpr: 3,
			theme,
			extraCss: FREEZE_CSS,
		});
		/* The required frame: exactly the phone viewport at 390x844 @3x, which is
		 * what the app's own screenshots are taken at. */
		const viewport = await pagep.shot();
		const viewportPath = `${outDir}kit-${theme}-390x844@3x.png`;
		await save(viewport, viewportPath);
		/* And the whole sheet in one image, because the review needs the parts
		 * that are below the fold on a 844-tall screen. Captured by growing the
		 * viewport to the document height rather than with a beyond-viewport clip —
		 * see `resize()` for why the clip was not reproducible. */
		await pagep.resize(pagep.metrics.h);
		const full = await pagep.shot();
		const fullPath = `${outDir}kit-${theme}-full@3x.png`;
		await save(full, fullPath);
		console.log(
			`${theme}: viewport ${viewport.length} B, full sheet ${pagep.metrics.h}pt -> ${full.length} B`,
		);
		console.log(
			`  resolved: ${pagep.state.cls || (theme === "light" ? "(no theme class)" : "NO THEME CLASS")} canvas ${pagep.state.canvas} · ${pagep.state.font.split(",")[0]}`,
		);
	}
}

/* ---- the 24-bit strip, shared by every store asset --------------------- */

/* Play requires JPEG or 24-bit PNG with NO alpha channel, and App Store Connect
 * rejects transparency; the capture always comes back RGBA (colour type 6). The
 * strip is part of the artefact, so it is applied to the fresh render too when
 * checking — otherwise the comparison would be between two different encodings
 * and would always fail. */
const stripAlpha24 = async (path) => {
	const bin = alphaTool();
	if (!bin) {
		console.warn(
			`warning: no ImageMagick, so ${path} may keep an alpha channel — run \`magick ${path} -alpha off PNG24:${path}\``,
		);
		process.exitCode = 1;
		return;
	}
	/* Drop the timestamp chunks for the same reason the icon generator does:
	 * a `tIME` chunk makes a byte gate impossible for no benefit. */
	await execFileAsync(
		bin,
		[path, "-alpha", "off", "-define", "png:exclude-chunks=time,date", `PNG24:${path}`],
	);
	const bytes = readFileSync(path);
	if (bytes[25] === 6) {
		console.error(`PROBLEM: ${path} is still RGBA after the strip`);
		process.exitCode = 1;
	}
};

/* ---- 3. the Play feature graphic -------------------------------------- */

if (targets.has("feature")) {
	const pagep = await openPage({
		file: "design/app-icon/store/play-feature-graphic.html",
		width: 1024,
		height: 500,
		dpr: 1,
		theme: "dark",
	});
	const png = await pagep.shot();
	const outPath = new URL("app-icon/store/play-feature-graphic-1024x500.png", root).pathname;
	const hasAlpha = png[25] === 6; /* PNG colour type: 6 = RGBA, 2 = RGB (byte 25 of IHDR) */
	console.log(
		`feature graphic: ${png.length} B, alpha channel: ${hasAlpha ? "present" : "none"}`,
	);
	await save(png, outPath, { reencode: hasAlpha ? stripAlpha24 : null });
}

/* ---- teardown helper --------------------------------------------------- */

let chromeTornDown = false;
async function teardownChrome() {
	if (chromeTornDown) return;
	chromeTornDown = true;
	primarySession.close();
	/* SIGTERM to the browser PID alone is not enough (measured: 0-5 helper
	 * processes survive, varying run to run), so the profile path is the scope —
	 * it is unique to this run, which is what keeps this from ever matching a
	 * browser the operator is using. The count is asserted rather than trusted. */
	proc.kill("SIGTERM");
	await new Promise((r) => setTimeout(r, 2000));
	try {
		execFileSync("pkill", ["-f", profile], { stdio: "ignore" });
	} catch {
		/* pkill exits 1 when nothing matched, which is the good case */
	}
	const left = (() => {
		try {
			return execFileSync("pgrep", ["-f", profile], { encoding: "utf8" })
				.trim()
				.split("\n")
				.filter(Boolean).length;
		} catch {
			return 0;
		}
	})();
	rmSync(profile, { recursive: true, force: true });
	if (left > 0) {
		console.error(
			`PROBLEM: ${left} Chrome process(es) still alive for ${profile}`,
		);
		process.exitCode = 1;
	} else {
		console.log("teardown: 0 processes left, profile removed");
	}
}

/* ---- 4. store-screenshot frames --------------------------------------- */

if (targets.has("frames")) {
	/* A template rendered with no query is not a listing: it is the empty slot,
	 * and it is rendered only so its canvas can be asserted against the store's
	 * spec. One surface at a time, from frames.json, so a template and the
	 * committed set rendered from it cannot disagree about a canvas. */
	const outDir = check
		? `${scratch}/frames`
		: new URL("store-screenshots/out/", root).pathname;
	mkdirSync(outDir, { recursive: true });
	const set = JSON.parse(
		readFileSync(new URL("store-screenshots/frames.json", root), "utf8"),
	);
	for (const surface of set.surfaces) {
		const pagep = await openPage({
			file: `design/store-screenshots/${surface.template}`,
			width: surface.canvas.width,
			height: surface.canvas.height,
			dpr: 1,
			theme: "dark",
		});
		const png = await pagep.shot();
		const path = `${outDir}/${surface.id}.png`;
		writeFileSync(path, png);
		const { width: w, height: h } = pngDimensions(png);
		const ok = w === surface.canvas.width && h === surface.canvas.height;
		console.log(
			`${surface.id}: ${w}x${h} ${ok ? "(matches the required size)" : `(PROBLEM: expected ${surface.canvas.width}x${surface.canvas.height})`}`,
		);
		if (!ok) process.exitCode = 1;
		previewTargets.push(path);
	}

	/* The committed listings: one PNG per frame in `frames.json`, rendered from
	 * the surface's template with that frame's caption and capture as data. These
	 * ARE committed artefacts (the set the store takes), so `--check` verifies
	 * every surface's frames byte-for-byte like the preview sheet, and the canvas
	 * size is asserted on every one — an off-size listing is rejected by the
	 * store, not resized. */
	const frameJobs = [];
	for (const surface of set.surfaces) {
		const frameDir = new URL(`store-screenshots/${surface.outDir}/`, root).pathname;
		if (!check) mkdirSync(frameDir, { recursive: true });
		for (const frame of surface.frames) {
			frameJobs.push({ surface, frame, frameDir });
		}
	}

	/* Pipeline Chrome capture with a bounded N-way async ImageMagick pool:
	 * Chrome renders sequentially on the single foreground tab (avoiding
	 * macOS multi-window GPU/rAF stalls) while up to `workers` async
	 * `magick` processes run alpha-strip + single-pass `mpr:diff` checks
	 * concurrently with the next frame renders. Every pooled promise handles
	 * rejections locally and the loop is wrapped in `try/finally` so an
	 * ImageMagick or CDP error can never bypass draining or Chrome teardown. */
	const inFlight = new Set();
	const compareTasks = [];
	const compareErrors = [];
	const enqueueCompare = (fn) => {
		const task = Promise.resolve()
			.then(fn)
			.catch((err) => {
				compareErrors.push(err);
			})
			.finally(() => {
				inFlight.delete(task);
			});
		inFlight.add(task);
		compareTasks.push(task);
		return task;
	};
	const waitForSlot = async () => {
		while (inFlight.size >= workers) {
			await Promise.race(inFlight);
		}
	};

	const jobLogs = new Array(frameJobs.length);
	let renderError = null;
	try {
		for (let idx = 0; idx < frameJobs.length; idx += 1) {
			const { surface, frame, frameDir } = frameJobs[idx];
			const logs = [];
			jobLogs[idx] = logs;
			const capture = `${surface.capture.dir}/${frame.slug}.png`;
			const query = {
				eyebrow: frame.eyebrow,
				headline: frame.headline,
				capture,
			};
			if (frame.crop) query.crop = frame.crop;
			const pagep = await openPage({
				file: `design/store-screenshots/${surface.template}`,
				width: surface.canvas.width,
				height: surface.canvas.height,
				dpr: 1,
				theme: "dark",
				query,
			});
			await pagep.evaluate(
				"Promise.all([...document.images].map((i) => i.decode().catch(() => null)))",
			);
			const shown = await pagep.evaluate(
				'(() => { const i = document.getElementById("capture"); return i === null ? null : { w: i.naturalWidth, h: i.naturalHeight }; })()',
			);
			if (
				shown === null ||
				shown.w !== surface.capture.pixels.width ||
				shown.h !== surface.capture.pixels.height
			) {
				console.error(
					`PROBLEM: ${surface.id}/${frame.slug} — the slot shows ` +
						`${shown === null ? "no image" : `${shown.w}x${shown.h}`} where ${capture} should be ` +
						`${surface.capture.pixels.width}x${surface.capture.pixels.height}`,
				);
				process.exitCode = 1;
				continue;
			}
			const meta = await pagep.evaluate(`(() => {
				const hit = /(\\d{3,4}\\s*×\\s*\\d{3,4})|@1x|\\balt:/i.exec(document.body.innerText);
				return { hit: hit === null ? null : hit[0], spec: document.querySelector(".spec") !== null };
			})()`);
			if (meta === null || meta.hit !== null || meta.spec) {
				console.error(
					`PROBLEM: ${surface.id}/${frame.slug} — the composed frame carries build metadata ` +
						`(${meta === null ? "the check could not run" : meta.spec ? "a .spec block" : JSON.stringify(meta.hit)})`,
				);
				process.exitCode = 1;
				continue;
			}
			const png = await pagep.shot();
			const faces = retainListing
				? await pagep
						.evaluate(
							'[...document.fonts].map(({ family, status, weight }) => ({ family, status, weight }))',
						)
						.catch(() => [])
				: [];
			const { width: w, height: h } = pngDimensions(png);
			const ok = w === surface.canvas.width && h === surface.canvas.height;
			logs.push(
				`${surface.id}/${frame.slug}: ${w}x${h} ${ok ? "(matches the required size)" : `(PROBLEM: expected ${surface.canvas.width}x${surface.canvas.height})`} · capture ${shown.w}x${shown.h}`,
			);
			if (!ok) {
				process.exitCode = 1;
				continue;
			}
			await waitForSlot();
			enqueueCompare(() =>
				save(png, `${frameDir}${frame.slug}.png`, {
					reencode: stripAlpha24,
					fuzz: surface.compareFuzz ?? 0,
					listing: { surface: surface.id, slug: frame.slug, faces },
					log: (line) => logs.push(line),
				}),
			);
		}
	} catch (err) {
		renderError = err;
	} finally {
		await Promise.allSettled(compareTasks);
		if (renderError !== null || compareErrors.length > 0) {
			await teardownChrome();
		}
	}
	for (const lines of jobLogs) {
		for (const line of lines ?? []) console.log(line);
	}
	if (compareErrors.length > 0) {
		for (const err of compareErrors) {
			console.error(
				`PROBLEM: frame comparison failed: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		process.exitCode = 1;
	}
	if (renderError !== null) throw renderError;
}

function pngDimensions(buf) {
	return {
		width: buf.readUInt32BE(16),
		height: buf.readUInt32BE(20),
	};
}

/* ---- teardown ---------------------------------------------------------- */

await teardownChrome();

/* Registered at exit rather than called on the success path, because the scratch
 * tree also survives a FAILING run: the check-mode verify copies and any frames
 * rendered for their size assertion are written before the verdict, so a
 * `process.exit(1)` at the end left a whole tree behind on every failure — five
 * of them accumulated across the first round's failing cases. A cleanup that only
 * runs when nothing went wrong is the one case that never needs it. */
process.on("exit", () => {
	if (!keepScratch) rmSync(scratch, { recursive: true, force: true });
});

/* ---- report ------------------------------------------------------------ */

if (check) {
	if (process.exitCode) {
		console.error(
			`\n${verified.length} of ${verified.length + failures.length} committed captures verified, ` +
				`${failures.length} stale`,
		);
		process.exit(1);
	}
	console.log(
		`${verified.length} committed captures verified against a fresh render (no files written)`,
	);
	console.log("captures are current");
} else if (previewTargets.length) {
	console.log(`\nwrote:\n${previewTargets.map((p) => `  ${p}`).join("\n")}`);
}
