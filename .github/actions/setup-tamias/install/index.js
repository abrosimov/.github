'use strict';

const { execFileSync } = require('node:child_process');
const {
  accessSync, appendFileSync, chmodSync, constants, mkdirSync, mkdtempSync,
  rmSync, symlinkSync, writeFileSync,
} = require('node:fs');
const { join, resolve } = require('node:path');
const { dockerConfigPrefix, dockerConfigState } = require('./cleanup.js');

const platforms = new Map([['X64', 'linux/amd64'], ['ARM64', 'linux/arm64']]);
const buildxFormat = '{{range .ClientInfo.Plugins}}{{if eq .Name "buildx"}}{{.Path}}{{end}}{{end}}';
const imageContext = resolve(__dirname, '..');

function required(env, name) {
  const value = env[name];
  if (!value) {
    throw new Error(`Missing ${name}.`);
  }
  return value;
}

function discoverBuildx(env, execute) {
  const path = execute('docker', ['info', '--format', buildxFormat], {
    env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
  if (!path) {
    throw new Error('An executable Docker Buildx plugin is required.');
  }
  const executable = resolve(path);
  accessSync(executable, constants.X_OK);
  return executable;
}

function extractTamias({ env, token, platform, runnerTemp, installDir, githubState, execute }) {
  const buildx = discoverBuildx(env, execute);
  const dockerConfig = mkdtempSync(join(runnerTemp, dockerConfigPrefix));
  try {
    // Register the directory before login so the runner can clean up after cancellation.
    appendFileSync(githubState, `${dockerConfigState}=${dockerConfig}\n`);
    // Keep the selected Buildx plugin visible after isolating registry credentials.
    const plugins = join(dockerConfig, 'cli-plugins');
    mkdirSync(plugins, { mode: 0o700 });
    symlinkSync(buildx, join(plugins, 'docker-buildx'));
    // An explicit auth entry prevents Docker from selecting a native credential helper.
    writeFileSync(join(dockerConfig, 'config.json'), '{"auths":{"ghcr.io":{}}}\n', { mode: 0o600 });

    const dockerEnv = { ...env, DOCKER_CONFIG: dockerConfig };
    execute('docker', ['login', 'ghcr.io', '--username', env.GITHUB_ACTOR, '--password-stdin'], {
      env: dockerEnv, input: token, stdio: ['pipe', 'inherit', 'inherit'],
    });
    execute('docker', ['buildx', 'build', '--platform', platform, '--pull', '--output', installDir, imageContext], {
      env: dockerEnv, stdio: ['ignore', 'inherit', 'inherit'],
    });
  } finally {
    rmSync(dockerConfig, { recursive: true, force: true });
  }
}

function installTamias(environment = process.env, execute = execFileSync) {
  const platform = platforms.get(environment.RUNNER_ARCH);
  if (environment.RUNNER_OS !== 'Linux' || !platform) {
    throw new Error('A Linux X64 or ARM64 runner is required.');
  }
  const token = required(environment, 'GHCR_TOKEN');
  required(environment, 'GITHUB_ACTOR');
  const githubPath = required(environment, 'GITHUB_PATH');
  const githubState = required(environment, 'GITHUB_STATE');
  const runnerTemp = resolve(required(environment, 'RUNNER_TEMP'));
  if (/[\r\n]/.test(runnerTemp)) {
    throw new Error('RUNNER_TEMP must be a single-line path.');
  }
  const env = { ...environment };
  delete env.GHCR_TOKEN;

  const installDir = mkdtempSync(join(runnerTemp, 'setup-tamias.'));
  try {
    extractTamias({ env, token, platform, runnerTemp, installDir, githubState, execute });
    const binary = join(installDir, 'tamias');
    chmodSync(binary, 0o700);
    execute(binary, ['--help'], { env, stdio: ['ignore', 'inherit', 'inherit'] });
    appendFileSync(githubPath, `${installDir}\n`);
  } catch (error) {
    rmSync(installDir, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { installTamias };

if (require.main === module) {
  try {
    installTamias();
  } catch (error) {
    console.error(`setup-tamias: ${error.message}`);
    process.exitCode = 1;
  }
}
