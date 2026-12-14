export function getPhoneFlowState({
  deviceMode,
  currentView = 'capture',
  isAnalyzing = false,
  hasCamera = false,
  hasVideoFile = false
} = {}) {
  if (deviceMode !== 'phone') return { view: 'hidden', captureSurfaceVisible: true };

  // Stay on results even if no landmarks could be detected so the failure is visible.
  const view = isAnalyzing ? 'analyzing' : currentView === 'results' ? 'results' : 'capture';
  return { view, captureSurfaceVisible: view === 'capture' && hasCamera && !hasVideoFile };
}

export function applyPhoneFlowUi({ documentRef = document, state }) {
  const el = id => documentRef.getElementById(id);
  const { view, captureSurfaceVisible } = state;
  documentRef.body.setAttribute('data-phone-flow-view', view);
  documentRef.body.setAttribute('data-phone-capture-surface', captureSurfaceVisible ? 'visible' : 'hidden');

  const capture = el('phone-capture-actions');
  const results = el('phone-result-actions');
  capture.hidden = view !== 'capture';
  el('phone-analysis-actions').hidden = view !== 'analyzing';
  results.hidden = view !== 'results';

  // Reuse the same actions on desktop and phone, including their disabled state.
  const controls = el('workflow-status');
  const setup = el('btn-capture-setup');
  const review = el('btn-result-review');
  const phone = view !== 'hidden';
  const reviewTarget = phone ? el('phone-result-buttons') : controls;
  if (setup.parentElement !== (phone ? capture : controls)) {
    if (phone) el('btn-phone-stage-analyze').after(setup);
    else controls.prepend(setup);
  }
  if (review.parentElement !== reviewTarget) {
    if (phone) reviewTarget.prepend(review);
    else setup.after(review);
  }
  review.classList.toggle('primary-action', phone);
}
