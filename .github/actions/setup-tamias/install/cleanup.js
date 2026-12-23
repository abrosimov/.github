'use strict';

const { rmSync } = require('node:fs');
const { basename, join, resolve } = require('node:path');

const dockerConfigPrefix = 'setup-tamias-auth.';
const dockerConfigState = 'tamias_docker_config';

function cleanupDockerConfig(environment = process.env) {
  const dockerConfig = environment[`STATE_${dockerConfigState}`];
  if (!dockerConfig) {
    return;
  }
  const runnerTemp = environment.RUNNER_TEMP;
  const directory = basename(dockerConfig);
  if (!runnerTemp || dockerConfig !== join(resolve(runnerTemp), directory)
    || !directory.startsWith(dockerConfigPrefix)
    || !/^[A-Za-z0-9]{6}$/.test(directory.slice(dockerConfigPrefix.length))) {
    throw new Error('Unexpected Docker configuration path in action state.');
  }
  rmSync(dockerConfig, { recursive: true, force: true });
}

module.exports = { dockerConfigPrefix, dockerConfigState };

if (require.main === module) {
  try {
    cleanupDockerConfig();
  } catch (error) {
    console.error(`setup-tamias: ${error.message}`);
    process.exitCode = 1;
  }
}
