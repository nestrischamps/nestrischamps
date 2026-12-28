import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const STACKRABBIT_REPO = 'https://github.com/GregoryCannon/StackRabbit.git';
const EMSDK_REPO = 'https://github.com/emscripten-core/emsdk.git';
const DEFAULT_BRANCH = 'master';
const TARGET_DIR = path.resolve(REPO_ROOT, 'public/views/stackrabbit');
const VERSION_FILE = path.join(TARGET_DIR, 'version.json');
const DEFAULT_EMSDK_DIR = path.join(os.homedir(), '.emsdk');
const MANAGED_ARTIFACTS = [
	'wasmRabbit.js',
	'wasmRabbit.wasm',
	'wasmRabbit.wasm.gz',
	'wasmRabbit.wasm.br',
	'wasmRabbit-worker.js',
	'version.json',
];

const IS_WINDOWS = process.platform === 'win32';
const FALLBACK_WASM_FLAGS = [
	'-O3',
	'-std=c++17',
	'-msimd128',
	'src/backend/wasm.cpp',
	'--bind',
	'-lembind',
	'-g0',
	'-sALLOW_MEMORY_GROWTH=1',
	'-sINITIAL_MEMORY=64MB',
	'-sMAXIMUM_MEMORY=2GB',
];

function printHelp() {
	console.log(`Usage: node scripts/update_stackrabbit.js [options]

Check for upstream StackRabbit updates, compile WASM artifacts via Emscripten,
and verify the result with NestrisChamps tests and linter.

Options:
  --check            Compare local version.json against upstream and exit
  --fail-on-update   With --check, exit 1 if an update is available or unknown
  --force            Rebuild even when local commit already matches upstream
  --repo <url>       Git repository URL (default: ${STACKRABBIT_REPO})
  --ref <ref>        Upstream branch, tag, or commit SHA (default: ${DEFAULT_BRANCH})
  --src-dir <path>   Build from an existing local StackRabbit checkout
  --emsdk-dir <path> Path to an emsdk installation directory
  --install-emsdk    Install/activate emsdk (latest) into ~/.emsdk (or --emsdk-dir)
  --skip-tests       Skip running "npm test" and "npm run lint" after compiling
  -h, --help         Show this help message
`);
}

function parseArgs(argv) {
	const opts = {
		check: false,
		failOnUpdate: false,
		force: false,
		repo: STACKRABBIT_REPO,
		ref: DEFAULT_BRANCH,
		srcDir: null,
		emsdkDir: null,
		installEmsdk: false,
		skipTests: false,
		help: false,
	};

	const requireValue = (flag, idx) => {
		if (idx + 1 >= argv.length || argv[idx + 1].startsWith('-')) {
			throw new Error(`Missing value for ${flag}`);
		}
		return argv[idx + 1];
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case '--check':
				opts.check = true;
				break;
			case '--fail-on-update':
				opts.failOnUpdate = true;
				break;
			case '--force':
				opts.force = true;
				break;
			case '--repo':
				opts.repo = requireValue(arg, i++);
				break;
			case '--ref':
				opts.ref = requireValue(arg, i++);
				break;
			case '--src-dir':
				opts.srcDir = path.resolve(requireValue(arg, i++));
				break;
			case '--emsdk-dir':
				opts.emsdkDir = path.resolve(requireValue(arg, i++));
				break;
			case '--install-emsdk':
				opts.installEmsdk = true;
				break;
			case '--skip-tests':
				opts.skipTests = true;
				break;
			case '-h':
			case '--help':
				opts.help = true;
				break;
			default:
				throw new Error(`Unknown option: ${arg}`);
		}
	}

	return opts;
}

function runCommand(command, args, options = {}) {
	const useShell =
		options.shell ?? (IS_WINDOWS && /\.(bat|cmd)$/i.test(command));
	const result = spawnSync(command, args, {
		stdio: options.stdio ?? 'inherit',
		cwd: options.cwd,
		env: options.env,
		encoding: options.encoding,
		shell: useShell,
	});

	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		throw new Error(
			`Command failed (${result.status}): ${command} ${args.join(' ')}`
		);
	}
	return result;
}

function readJsonSafe(filePath) {
	if (!fs.existsSync(filePath)) return null;
	try {
		return JSON.parse(fs.readFileSync(filePath, 'utf8'));
	} catch {
		return null;
	}
}

function sha256File(filePath) {
	if (!fs.existsSync(filePath)) return null;
	const hash = crypto.createHash('sha256');
	hash.update(fs.readFileSync(filePath));
	return hash.digest('hex');
}

function getUpstreamCommitForRef(ref, repo) {
	if (/^[0-9a-f]{40}$/i.test(ref)) {
		return ref.toLowerCase();
	}

	const output = execFileSync(
		'git',
		[
			'ls-remote',
			repo,
			`refs/heads/${ref}`,
			`refs/tags/${ref}^{}`,
			`refs/tags/${ref}`,
		],
		{ encoding: 'utf8' }
	).trim();

	if (!output) {
		throw new Error(`Could not resolve ref "${ref}" on ${repo}`);
	}

	const lines = output.split(/\r?\n/).map(line => line.split(/\s+/));
	const derefTag = lines.find(([, name]) => name === `refs/tags/${ref}^{}`);
	const exact = derefTag || lines[0];
	return exact[0];
}

function formatBytes(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function checkForUpdates(opts, localVersion) {
	console.log(
		`Checking upstream StackRabbit (${opts.repo}, ref: ${opts.ref})...`
	);
	const upstreamCommit = getUpstreamCommitForRef(opts.ref, opts.repo);
	const localCommit = localVersion?.commit || null;

	console.log(`Local commit:    ${localCommit || 'unknown (no version.json)'}`);
	if (localVersion?.commitDate) {
		console.log(`Local date:      ${localVersion.commitDate}`);
	}
	console.log(`Upstream commit: ${upstreamCommit}`);

	if (localCommit && localCommit === upstreamCommit) {
		console.log('Status: Up to date.');
		return { upToDate: true, upstreamCommit };
	}

	console.log(
		localCommit
			? 'Status: Update available! Run "npm run stackrabbit:update" to rebuild.'
			: 'Status: Local version unknown; run "npm run stackrabbit:update" to sync and record version.json.'
	);
	return { upToDate: false, upstreamCommit };
}

function buildEmsdkEnv(emsdkDir) {
	const upstreamEmscriptenDir = path.join(emsdkDir, 'upstream', 'emscripten');
	const currentPath = process.env.PATH || '';
	const pathEntries = [emsdkDir, upstreamEmscriptenDir, currentPath].filter(
		Boolean
	);

	return {
		...process.env,
		EMSDK: emsdkDir,
		EM_CONFIG: path.join(emsdkDir, '.emscripten'),
		PATH: pathEntries.join(path.delimiter),
	};
}

function findEmppInEmsdkDir(emsdkDir) {
	if (!emsdkDir) return null;
	const emppName = IS_WINDOWS ? 'em++.bat' : 'em++';
	const emppPath = path.join(emsdkDir, 'upstream', 'emscripten', emppName);
	if (!fs.existsSync(emppPath)) return null;

	return {
		empp: emppPath,
		env: buildEmsdkEnv(emsdkDir),
		shell: IS_WINDOWS,
	};
}

function findEmppOnPath() {
	const emppName = IS_WINDOWS ? 'em++.bat' : 'em++';
	const probe = spawnSync(emppName, ['--version'], {
		stdio: 'pipe',
		encoding: 'utf8',
		shell: IS_WINDOWS,
	});
	if (!probe.error && probe.status === 0) {
		return {
			empp: emppName,
			env: process.env,
			shell: IS_WINDOWS,
		};
	}
	return null;
}

function installEmsdk(emsdkDir) {
	console.log(`Installing Emscripten SDK into ${emsdkDir}...`);
	if (!fs.existsSync(emsdkDir)) {
		runCommand('git', ['clone', '--depth', '1', EMSDK_REPO, emsdkDir]);
	} else if (!fs.existsSync(path.join(emsdkDir, 'emsdk.py'))) {
		throw new Error(
			`Directory ${emsdkDir} already exists and does not look like an emsdk checkout.`
		);
	}

	const emsdkBin = path.join(emsdkDir, IS_WINDOWS ? 'emsdk.bat' : 'emsdk');
	runCommand(emsdkBin, ['install', 'latest'], {
		cwd: emsdkDir,
		shell: IS_WINDOWS,
	});
	runCommand(emsdkBin, ['activate', 'latest'], {
		cwd: emsdkDir,
		shell: IS_WINDOWS,
	});
}

function printMissingEmscriptenHelp(targetEmsdkDir) {
	console.error(`
Emscripten (em++) was not found.

Setup instructions:
  Automatic (Linux / macOS / Windows):
    node scripts/update_stackrabbit.js --install-emsdk

  Linux / macOS (manual):
    git clone https://github.com/emscripten-core/emsdk.git "${targetEmsdkDir}"
    cd "${targetEmsdkDir}"
    ./emsdk install latest
    ./emsdk activate latest
    source ./emsdk_env.sh

  Windows (PowerShell / cmd, manual):
    git clone https://github.com/emscripten-core/emsdk.git "${targetEmsdkDir}"
    cd "${targetEmsdkDir}"
    emsdk.bat install latest
    emsdk.bat activate latest
    emsdk_env.bat

Then re-run: npm run stackrabbit:update
`);
}

function resolveEmpp(opts) {
	const preferredEmsdkDir =
		opts.emsdkDir || process.env.EMSDK || DEFAULT_EMSDK_DIR;

	if (opts.emsdkDir || process.env.EMSDK) {
		const found = findEmppInEmsdkDir(preferredEmsdkDir);
		if (found) return found;
	}

	const onPath = findEmppOnPath();
	if (onPath) return onPath;

	const defaultFound = findEmppInEmsdkDir(DEFAULT_EMSDK_DIR);
	if (defaultFound) return defaultFound;

	if (opts.installEmsdk) {
		installEmsdk(preferredEmsdkDir);
		const installed = findEmppInEmsdkDir(preferredEmsdkDir);
		if (installed) return installed;
		throw new Error(
			`emsdk was installed into ${preferredEmsdkDir}, but em++ could not be located.`
		);
	}

	printMissingEmscriptenHelp(preferredEmsdkDir);
	process.exit(1);
}

function getEmscriptenVersion(emppInfo) {
	const result = runCommand(emppInfo.empp, ['--version'], {
		stdio: 'pipe',
		encoding: 'utf8',
		env: emppInfo.env,
		shell: emppInfo.shell,
	});
	const firstLine = (result.stdout || '').split(/\r?\n/).find(Boolean);
	return firstLine ? firstLine.trim() : 'unknown';
}

function tokenizeCommand(cmd) {
	const tokens = [];
	let current = '';
	let quote = null;

	for (let i = 0; i < cmd.length; i++) {
		const ch = cmd[i];
		if (quote) {
			if (ch === quote) {
				quote = null;
			} else {
				current += ch;
			}
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (/\s/.test(ch)) {
			if (current) {
				tokens.push(current);
				current = '';
			}
		} else {
			current += ch;
		}
	}
	if (current) tokens.push(current);
	return tokens;
}

function buildEmppArgs(srcDir, outputJsPath) {
	const upstreamPkg = readJsonSafe(path.join(srcDir, 'package.json'));
	const wasmBuildScript = upstreamPkg?.scripts?.wasm_build;

	let rawArgs = [...FALLBACK_WASM_FLAGS];
	if (typeof wasmBuildScript === 'string') {
		const tokens = tokenizeCommand(wasmBuildScript);
		if (tokens[0] === 'em++' || tokens[0] === 'emcc') {
			rawArgs = tokens.slice(1);
		}
	}

	const args = [];
	let replacedOutput = false;
	for (let i = 0; i < rawArgs.length; i++) {
		const token = rawArgs[i];
		if (token === '-o' && i + 1 < rawArgs.length) {
			args.push('-o', outputJsPath);
			replacedOutput = true;
			i++;
		} else if (token.startsWith('-o') && token.length > 2) {
			args.push('-o', outputJsPath);
			replacedOutput = true;
		} else {
			args.push(token);
		}
	}

	if (!replacedOutput) {
		args.push('-o', outputJsPath);
	}
	return args;
}

function checkoutUpstream(ref, cloneDir, repo) {
	console.log(`Cloning StackRabbit (${repo} @ ${ref}) into ${cloneDir}...`);
	if (/^[0-9a-f]{7,40}$/i.test(ref)) {
		runCommand('git', ['init', cloneDir]);
		runCommand('git', ['remote', 'add', 'origin', repo], {
			cwd: cloneDir,
		});
		const fetchProbe = spawnSync(
			'git',
			['fetch', '--depth', '1', 'origin', ref],
			{ cwd: cloneDir, stdio: 'inherit' }
		);
		if (fetchProbe.status !== 0) {
			runCommand('git', ['fetch', 'origin'], { cwd: cloneDir });
		}
		runCommand('git', ['checkout', ref], { cwd: cloneDir });
		return;
	}

	runCommand('git', ['clone', '--depth', '1', '--branch', ref, repo, cloneDir]);
}

function getRepoCommitMetadata(srcDir) {
	const output = execFileSync('git', ['log', '-1', '--format=%H%n%cI%n%s'], {
		cwd: srcDir,
		encoding: 'utf8',
	}).trim();
	const [commit, commitDate, ...subjectParts] = output.split(/\r?\n/);
	return {
		commit,
		commitDate,
		commitMessage: subjectParts.join(' '),
	};
}

function backupExistingArtifacts(backupDir) {
	const backedUp = [];

	for (const name of MANAGED_ARTIFACTS) {
		const src = path.join(TARGET_DIR, name);
		if (fs.existsSync(src)) {
			fs.copyFileSync(src, path.join(backupDir, name));
			backedUp.push(name);
		}
	}
	return backedUp;
}

function restoreArtifacts(backupDir, backedUp) {
	for (const name of MANAGED_ARTIFACTS) {
		const dst = path.join(TARGET_DIR, name);
		const bak = path.join(backupDir, name);
		if (backedUp.includes(name) && fs.existsSync(bak)) {
			fs.copyFileSync(bak, dst);
		} else if (!backedUp.includes(name) && fs.existsSync(dst)) {
			fs.rmSync(dst, { force: true });
		}
	}
}

function updateWorkerVersion(workerPath, shortCommit) {
	const pattern = /^(const WASM_RABBIT_VERSION = ')[^']*(';)$/m;
	const src = fs.readFileSync(workerPath, 'utf8');
	if (!pattern.test(src)) {
		throw new Error(
			`Could not find WASM_RABBIT_VERSION constant in ${workerPath}`
		);
	}
	const updated = src.replace(pattern, `$1${shortCommit}$2`);
	fs.writeFileSync(workerPath, updated);
}

function runVerificationSuite() {
	const npmCmd = IS_WINDOWS ? 'npm.cmd' : 'npm';
	console.log('Running NestrisChamps test suite (npm test)...');
	runCommand(npmCmd, ['test'], { cwd: REPO_ROOT, shell: IS_WINDOWS });

	console.log('Running NestrisChamps linter (npm run lint)...');
	runCommand(npmCmd, ['run', 'lint'], { cwd: REPO_ROOT, shell: IS_WINDOWS });
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		printHelp();
		return;
	}

	const localVersion = readJsonSafe(VERSION_FILE);

	if (opts.check) {
		const { upToDate } = checkForUpdates(opts, localVersion);
		if (!upToDate && opts.failOnUpdate) {
			process.exit(1);
		}
		return;
	}

	if (!opts.srcDir && !opts.force && localVersion?.commit) {
		const upstreamCommit = getUpstreamCommitForRef(opts.ref, opts.repo);
		if (localVersion.commit === upstreamCommit) {
			console.log(
				`StackRabbit is already up to date at ${upstreamCommit}. Use --force to rebuild anyway.`
			);
			return;
		}
	}

	const emppInfo = resolveEmpp(opts);
	const emscriptenVersion = getEmscriptenVersion(emppInfo);
	console.log(`Using Emscripten: ${emscriptenVersion}`);

	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stackrabbit-'));
	const cloneDir = path.join(tempRoot, 'src');
	const stagingDir = path.join(tempRoot, 'staging');
	const backupDir = path.join(tempRoot, 'backup');
	fs.mkdirSync(stagingDir, { recursive: true });
	fs.mkdirSync(backupDir, { recursive: true });

	try {
		const srcDir = opts.srcDir || cloneDir;
		if (!opts.srcDir) {
			checkoutUpstream(opts.ref, cloneDir, opts.repo);
		} else {
			console.log(`Using local StackRabbit checkout at ${srcDir}...`);
		}

		const meta = getRepoCommitMetadata(srcDir);
		if (!opts.force && localVersion?.commit === meta.commit) {
			console.log(
				`StackRabbit is already up to date at ${meta.commit}. Use --force to rebuild anyway.`
			);
			return;
		}

		const stagedJs = path.join(stagingDir, 'wasmRabbit.js');
		const stagedWasm = path.join(stagingDir, 'wasmRabbit.wasm');
		const stagedWasmGz = path.join(stagingDir, 'wasmRabbit.wasm.gz');
		const stagedWasmBr = path.join(stagingDir, 'wasmRabbit.wasm.br');
		const emppArgs = buildEmppArgs(srcDir, stagedJs);

		console.log(`Compiling StackRabbit WASM (${meta.commit.slice(0, 7)})...`);
		runCommand(emppInfo.empp, emppArgs, {
			cwd: srcDir,
			env: emppInfo.env,
			shell: emppInfo.shell,
		});

		for (const file of [stagedJs, stagedWasm]) {
			if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
				throw new Error(`Expected non-empty build artifact missing: ${file}`);
			}
		}

		console.log('Generating pre-compressed .wasm.gz and .wasm.br assets...');
		const wasmBuf = fs.readFileSync(stagedWasm);
		fs.writeFileSync(
			stagedWasmGz,
			zlib.gzipSync(wasmBuf, { level: zlib.constants.Z_BEST_COMPRESSION })
		);
		fs.writeFileSync(
			stagedWasmBr,
			zlib.brotliCompressSync(wasmBuf, {
				params: {
					[zlib.constants.BROTLI_PARAM_QUALITY]:
						zlib.constants.BROTLI_MAX_QUALITY,
				},
			})
		);

		const shortCommit = meta.commit.slice(0, 7);

		const upstreamWorkerPath = path.join(
			srcDir,
			'src/wasm/sample_client/wasmRabbit-worker.js'
		);
		const upstreamWorkerSha256 = sha256File(upstreamWorkerPath);
		if (
			localVersion?.upstreamWorkerSha256 &&
			upstreamWorkerSha256 &&
			localVersion.upstreamWorkerSha256 !== upstreamWorkerSha256
		) {
			console.warn(
				'\nWARNING: Upstream src/wasm/sample_client/wasmRabbit-worker.js changed!'
			);
			console.warn(
				'Review public/views/stackrabbit/wasmRabbit-worker.js for wire-format or API updates.\n'
			);
		}

		fs.mkdirSync(TARGET_DIR, { recursive: true });
		const backedUp = backupExistingArtifacts(backupDir);

		const targetJs = path.join(TARGET_DIR, 'wasmRabbit.js');
		const targetWasm = path.join(TARGET_DIR, 'wasmRabbit.wasm');
		const targetWasmGz = path.join(TARGET_DIR, 'wasmRabbit.wasm.gz');
		const targetWasmBr = path.join(TARGET_DIR, 'wasmRabbit.wasm.br');
		const targetWorkerJs = path.join(TARGET_DIR, 'wasmRabbit-worker.js');

		try {
			fs.copyFileSync(stagedJs, targetJs);
			fs.copyFileSync(stagedWasm, targetWasm);
			fs.copyFileSync(stagedWasmGz, targetWasmGz);
			fs.copyFileSync(stagedWasmBr, targetWasmBr);
			updateWorkerVersion(targetWorkerJs, shortCommit);

			const newVersion = {
				repo: opts.srcDir ? `local:${opts.srcDir}` : opts.repo,
				branch: opts.ref,
				commit: meta.commit,
				commitDate: meta.commitDate,
				commitMessage: meta.commitMessage,
				upstreamWorkerSha256,
				emscriptenVersion,
				builtAt: new Date().toISOString(),
			};
			fs.writeFileSync(
				VERSION_FILE,
				JSON.stringify(newVersion, null, '\t') + '\n'
			);

			if (!opts.skipTests) {
				runVerificationSuite();
			}
		} catch (err) {
			console.error(
				`\nError after staging artifacts (${err.message}). Restoring previous StackRabbit files...`
			);
			restoreArtifacts(backupDir, backedUp);
			throw err;
		}

		const jsSize = formatBytes(fs.statSync(targetJs).size);
		const wasmSize = formatBytes(fs.statSync(targetWasm).size);
		const wasmGzSize = formatBytes(fs.statSync(targetWasmGz).size);
		const wasmBrSize = formatBytes(fs.statSync(targetWasmBr).size);

		console.log(`
StackRabbit update complete!
  Previous commit: ${localVersion?.commit || 'unknown'}
  Updated commit:  ${meta.commit} (${meta.commitDate})
  Commit message:  ${meta.commitMessage}
  Artifacts:
    - public/views/stackrabbit/wasmRabbit.js      (${jsSize})
    - public/views/stackrabbit/wasmRabbit.wasm    (${wasmSize})
    - public/views/stackrabbit/wasmRabbit.wasm.gz (${wasmGzSize})
    - public/views/stackrabbit/wasmRabbit.wasm.br (${wasmBrSize})
    - public/views/stackrabbit/wasmRabbit-worker.js (WASM_RABBIT_VERSION = ${shortCommit})
    - public/views/stackrabbit/version.json

Next steps:
  git status
  git diff public/views/stackrabbit/version.json public/views/stackrabbit/wasmRabbit-worker.js
  git add public/views/stackrabbit/ && git commit -m "deps: upgrade stackrabbit to ${shortCommit}"
`);
	} finally {
		fs.rmSync(tempRoot, { recursive: true, force: true });
	}
}

try {
	main();
} catch (err) {
	console.error(`Error: ${err.message}`);
	process.exit(1);
}
