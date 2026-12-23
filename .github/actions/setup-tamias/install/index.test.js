'use strict';

const assert = require('node:assert/strict');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { test } = require('node:test');
const { installTamias } = require('./index.js');

const initialPath = '/already/on/path\n';
const fakeJobToken = 'fixture-only-job-credential';
const originalDockerConfig = '{"credsStore":"runner-helper"}\n';
const selectedPlugin = 'selected Buildx fixture';

for (const [architecture, platform] of [['X64', 'linux/amd64'], ['ARM64', 'linux/arm64']]) {
  test(`installs the ${architecture} binary after checking its help`, (t) => {
    const fixture = installFixture(t, architecture);
    fixture.run();

    assert.deepEqual(fixture.calls, ['info', 'login', 'buildx', 'help']);
    assert.equal(fixture.platform, platform);
    assert.equal(readFileSync(fixture.githubPath, 'utf8'), initialPath + fixture.installDir + '\n');
    assert.ok(existsSync(join(fixture.installDir, 'tamias')));
    assertDockerCleanup(fixture);
  });
}

for (const [failAt, calls] of [
  ['buildx', ['info', 'login', 'buildx']],
  ['help', ['info', 'login', 'buildx', 'help']],
]) {
  test(`keeps the runner path unchanged when ${failAt} fails`, (t) => {
    const fixture = installFixture(t, 'X64', failAt);

    assert.throws(fixture.run, { message: `fixture ${failAt} failure` });

    assert.deepEqual(fixture.calls, calls);
    assert.equal(readFileSync(fixture.githubPath, 'utf8'), initialPath);
    assertDockerCleanup(fixture);
  });
}

function installFixture(t, architecture, failAt) {
  const root = mkdtempSync(join(tmpdir(), 'tamias runner '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runnerConfig = join(root, 'runner-docker');
  const githubPath = join(root, 'github-path');
  const buildx = join(root, 'selected-buildx');
  mkdirSync(runnerConfig);
  writeFileSync(join(runnerConfig, 'config.json'), originalDockerConfig);
  writeFileSync(githubPath, initialPath);
  writeFileSync(buildx, selectedPlugin, { mode: 0o700 });
  const environment = {
    RUNNER_OS: 'Linux', RUNNER_ARCH: architecture, RUNNER_TEMP: root,
    GITHUB_ACTOR: 'fixture-actor', GITHUB_PATH: githubPath,
    GHCR_TOKEN: fakeJobToken, DOCKER_CONFIG: runnerConfig,
  };
  const fixture = { githubPath, runnerConfig, buildx, calls: [] };
  fixture.run = () => installTamias(environment, execute);

  function execute(executable, argv, options) {
    const step = executable === 'docker' ? argv[0] : 'help';
    fixture.calls.push(step);
    assert.ok(options.env, 'child must have an explicit environment');
    assert.equal(Object.hasOwn(options.env, 'GHCR_TOKEN'), false);
    assert.ok(![executable, ...argv, ...Object.values(options.env)].some((value) => value.includes(fakeJobToken)),
      'credential must never enter argv or a child environment');

    if (step === 'login') {
      assert.equal(String(options.input), fakeJobToken);
      assert.equal(options.stdio[0], "pipe");
      assert.ok(argv.includes('--password-stdin'));
      assert.equal(argv[1], 'ghcr.io');
      assert.equal(argument(argv, '--username'), 'fixture-actor');
      fixture.authDir = options.env.DOCKER_CONFIG;
      assert.notEqual(fixture.authDir, runnerConfig);
      assert.equal(dirname(fixture.authDir), root);
      assert.deepEqual(JSON.parse(readFileSync(join(fixture.authDir, 'config.json'), 'utf8')), { auths: { 'ghcr.io': {} } });
      writeFileSync(join(fixture.authDir, 'config.json'), 'fixture login wrote authentication');
      return '';
    }
    assert.equal(options.input, undefined, 'only docker login receives stdin');

    if (step === 'info') {
      return buildx + '\n';
    }
    if (step === 'buildx') {
      assert.equal(argv[1], 'build');
      fixture.platform = argument(argv, '--platform');
      fixture.installDir = argument(argv, '--output');
      assert.equal(dirname(fixture.installDir), root);
      assert.equal(options.env.DOCKER_CONFIG, fixture.authDir);
      assert.equal(readFileSync(join(fixture.authDir, 'cli-plugins', 'docker-buildx'), 'utf8'), selectedPlugin);
      if (failAt === step) {
        throw new Error('fixture buildx failure');
      }
      writeFileSync(join(fixture.installDir, 'tamias'), 'extracted binary');
      return '';
    }

    assert.equal(executable, join(fixture.installDir, 'tamias'));
    assert.deepEqual(argv, ['--help']);
    assert.equal(readFileSync(executable, 'utf8'), 'extracted binary');
    assert.equal(readFileSync(githubPath, 'utf8'), initialPath, 'check help before publishing the directory');
    if (failAt === step) {
      throw new Error('fixture help failure');
    }
    return '';
  }

  return fixture;
}

function argument(argv, option) {
  const index = argv.indexOf(option);
  assert.ok(index >= 0 && index + 1 < argv.length, `missing ${option} argument`);
  return argv[index + 1];
}

function assertDockerCleanup(fixture) {
  assert.ok(fixture.authDir, 'docker login must use an isolated configuration');
  assert.equal(existsSync(fixture.authDir), false, 'isolated authentication and its plugin must be removed');
  assert.equal(readFileSync(join(fixture.runnerConfig, 'config.json'), 'utf8'), originalDockerConfig);
  assert.equal(readFileSync(fixture.buildx, 'utf8'), selectedPlugin);
}
