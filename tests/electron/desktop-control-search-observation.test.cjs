const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('search readiness stops on focus loss and refreshes only live missing popup IDs', { skip: process.platform !== 'darwin' }, () => {
  const source = readFileSync(path.join(__dirname, '../../scripts/build/computer-use-helper/SearchObservation.swift'), 'utf8');
  const cases = `
    precondition(searchReadiness(focusChanged: { true }, hasPopup: { fatalError("should not poll") },
      hasExpandedOptions: { fatalError("should not inspect AX") }, labelsBeforeInput: ["old"],
      currentLabels: { fatalError("should not read labels") }, deadlineReached: { false }) == .focusChanged)
    precondition(searchReadiness(focusChanged: { false }, hasPopup: { true },
      hasExpandedOptions: { fatalError("a detached popup is already observable") }, labelsBeforeInput: ["old"],
      currentLabels: { [] }, deadlineReached: { false }) == .popup)
    precondition(searchReadiness(focusChanged: { false }, hasPopup: { false },
      hasExpandedOptions: { false }, labelsBeforeInput: ["old"],
      currentLabels: { ["old", "new"] }, deadlineReached: { false }) == .inlineCandidate)
    precondition(searchReadiness(focusChanged: { false }, hasPopup: { false },
      hasExpandedOptions: { false }, labelsBeforeInput: ["old"],
      currentLabels: { ["old"] }, deadlineReached: { true }) == .deadline)
    precondition(shouldRefreshSearchPopupInventory(observed: [7], visible: [7], shareable: [], retries: 0))
    precondition(!shouldRefreshSearchPopupInventory(observed: [7], visible: [9], shareable: [], retries: 0))
    precondition(!shouldRefreshSearchPopupInventory(observed: [7], visible: [7], shareable: [7], retries: 0))
    precondition(!shouldRefreshSearchPopupInventory(observed: [7], visible: [7], shareable: [], retries: 2))
  `;
  execFileSync('/usr/bin/swift', ['-module-cache-path', path.join(os.tmpdir(), 'pi-studio-swift-module-cache'), '-'], {
    input: source + '\n' + cases, timeout: 60000,
  });
});
