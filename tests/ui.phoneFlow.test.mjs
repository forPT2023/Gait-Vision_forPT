import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPhoneFlowUi, getPhoneFlowState } from '../src/ui/phoneFlow.js';

test('the phone uses separate capture, progress and results views', () => {
  const deviceMode = 'phone';
  assert.deepEqual(getPhoneFlowState({ deviceMode }), { view: 'capture', captureSurfaceVisible: false });
  assert.deepEqual(getPhoneFlowState({ deviceMode, isAnalyzing: true, currentView: 'results' }),
    { view: 'analyzing', captureSurfaceVisible: false });
  assert.deepEqual(getPhoneFlowState({ deviceMode, currentView: 'results' }),
    { view: 'results', captureSurfaceVisible: false });
});

test('only live camera capture shows the analysis canvas on phone', () => {
  const deviceMode = 'phone';
  assert.equal(getPhoneFlowState({ deviceMode, hasCamera: true }).captureSurfaceVisible, true);
  assert.equal(getPhoneFlowState({ deviceMode, hasCamera: true, hasVideoFile: true }).captureSurfaceVisible, false);
  assert.equal(getPhoneFlowState({ deviceMode, hasCamera: true, isAnalyzing: true }).captureSurfaceVisible, false);
  assert.deepEqual(getPhoneFlowState({ deviceMode: 'desktop', hasVideoFile: true }),
    { view: 'hidden', captureSurfaceVisible: true });
});

test('the same setup and review buttons follow the active device layout', () => {
  const capture = {};
  const progress = {};
  const results = {};
  const resultButtons = {};
  const controls = {};
  const setup = { parentElement: controls };
  const review = { parentElement: controls, classList: new Set() };
  review.classList.toggle = (name, active) => active ? review.classList.add(name) : review.classList.delete(name);
  const analyze = { after: element => { element.parentElement = capture; } };
  resultButtons.prepend = element => { element.parentElement = resultButtons; };
  controls.prepend = element => { element.parentElement = controls; };
  setup.after = element => { element.parentElement = controls; };
  const elements = {
    'phone-capture-actions': capture, 'phone-analysis-actions': progress, 'phone-result-actions': results,
    'phone-result-buttons': resultButtons, 'btn-phone-stage-analyze': analyze, 'workflow-status': controls, 'btn-capture-setup': setup,
    'btn-result-review': review
  };
  const attributes = {};
  const documentRef = {
    body: { setAttribute: (key, value) => { attributes[key] = value; } },
    getElementById: id => elements[id]
  };
  const apply = options => applyPhoneFlowUi({ documentRef, state: getPhoneFlowState(options) });
  apply({ deviceMode: 'phone', hasCamera: true });
  assert.deepEqual([capture.hidden, progress.hidden, results.hidden], [false, true, true]);
  assert.equal(attributes['data-phone-capture-surface'], 'visible');
  assert.equal(setup.parentElement, capture);
  assert.equal(review.parentElement, resultButtons);
  assert.ok(review.classList.has('primary-action'));

  apply({ deviceMode: 'phone', currentView: 'results' });
  assert.deepEqual([capture.hidden, progress.hidden, results.hidden], [true, true, false]);
  assert.equal(attributes['data-phone-flow-view'], 'results');

  apply({ deviceMode: 'tablet' });
  assert.deepEqual([capture.hidden, progress.hidden, results.hidden], [true, true, true]);
  assert.equal(setup.parentElement, controls);
  assert.equal(review.parentElement, controls);
  assert.ok(!review.classList.has('primary-action'));
});
