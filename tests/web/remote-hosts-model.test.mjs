import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countHostStatuses,
  filterRemoteHosts,
  formatHardwareSummary,
  isAgentAuthSupported,
  validateProbeCommandList,
  visibleCliBadges,
} from '../../web/src/features/remote-hosts/remote-hosts-model.ts';

test('validateProbeCommandList accepts safe CLI names and rejects injection attempts', () => {
  const res = validateProbeCommandList('aider, uv, -v, foo;bar, $(id), my_cli.2');
  assert.deepEqual(res.commands, ['aider', 'uv', 'my_cli.2']);
  assert.deepEqual(res.invalid, ['-v', 'foo;bar', '$(id)']);
});

test('isAgentAuthSupported disables SSH Agent on Windows only in Phase 1', () => {
  assert.equal(isAgentAuthSupported('win32'), false);
  assert.equal(isAgentAuthSupported('darwin'), true);
  assert.equal(isAgentAuthSupported('linux'), true);
});

test('filterRemoteHosts, countHostStatuses, formatHardwareSummary & visibleCliBadges', () => {
  const hosts = [
    {
      id: '1',
      name: 'gpu-a100-01',
      groupName: '研发集群',
      tags: ['gpu', 'a100'],
      kind: 'ssh',
      riskTier: 'dev',
      hostRevision: 1,
      host: '10.0.1.24',
      port: 22,
      username: 'ubuntu',
      authMethod: 'agent',
      privateKeyPath: '',
      agentSocketPath: '',
      hasPasswordSecret: false,
      hasPrivateKeySecret: false,
      hasPassphraseSecret: false,
      defaultWorkdir: '/data/work',
      hostKeyAlgorithm: 'ssh-ed25519',
      hostKeyFingerprint: 'SHA256:aaa',
      customProbeCommands: [],
      capabilities: {
        osPretty: 'Ubuntu 24.04',
        arch: 'x86_64',
        cpuCores: 16,
        memoryGb: 64,
        gpuSummary: 'A100 80GB',
        detectedClis: [
          { name: 'claude', status: 'installed', category: 'agent' },
          { name: 'codex', status: 'unknown', category: 'agent', reason: 'timeout' },
          { name: 'docker', status: 'missing', category: 'runtime' },
        ],
      },
      lastStatus: 'reachable',
      lastLatencyMs: 24,
      lastCheckedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
    },
    {
      id: '2',
      name: 'prod-api-01',
      groupName: '生产',
      tags: ['prod'],
      kind: 'ssh',
      riskTier: 'prod',
      hostRevision: 2,
      host: '10.0.9.10',
      port: 2222,
      username: 'ops',
      authMethod: 'key-file',
      privateKeyPath: '~/.ssh/id_prod',
      agentSocketPath: '',
      hasPasswordSecret: false,
      hasPrivateKeySecret: false,
      hasPassphraseSecret: false,
      defaultWorkdir: '',
      hostKeyAlgorithm: '',
      hostKeyFingerprint: '',
      customProbeCommands: [],
      capabilities: {},
      lastStatus: 'fingerprint_mismatch',
      lastLatencyMs: null,
      lastCheckedAt: 2000,
      createdAt: 1000,
      updatedAt: 2000,
    },
  ];

  const counts = countHostStatuses(hosts);
  assert.equal(counts.all, 2);
  assert.equal(counts.reachable, 1);
  assert.equal(counts.fingerprint_mismatch, 1);

  assert.equal(filterRemoteHosts(hosts, { query: 'claude' }).length, 1);
  assert.equal(filterRemoteHosts(hosts, { risk: 'prod' }).length, 1);
  assert.equal(filterRemoteHosts(hosts, { status: 'fingerprint_mismatch' }).length, 1);
  assert.equal(formatHardwareSummary(hosts[0]), 'Ubuntu 24.04 · x86_64 · 16C · 64G · A100 80GB');
  assert.deepEqual(visibleCliBadges(hosts[0]).map((c) => `${c.name}:${c.status}`), ['claude:installed', 'codex:unknown']);
});
