const COLORS = Object.freeze({ pass: '#146542', reject: '#b4233b', error: '#875000', waiting: '#52647c' });

// Keep result fields independent: the old summary line truncates at 60 chars.
export function createVrInspectionPanel(parent, { panel, label, backgroundZ, textZ }) {
  panel(parent, { width: 2.46, height: 0.44, radius: 0.045, fill: '#ffffff', stroke: 'rgba(86,128,190,0.38)' },
    { x: 0, y: 0.8, z: backgroundZ });
  const field = (value, x, y, width, wrapCount) => label(parent, value,
    { x, y, z: textZ, width, wrapCount, color: COLORS.waiting });
  const nodes = {
    badge: field('WAITING', -1.15, 0.92, 0.58, 8),
    history: field('No inspection yet', -0.48, 0.96, 1.65, 58),
    time: field('No inspection received', -0.48, 0.9, 1.65, 58),
    age: field('Waiting for the first inspection', -1.15, 0.83, 2.25, 85),
    reason: field('Waiting for an AI inspection result', -1.15, 0.74, 2.25, 75),
    scope: field('AI inspection result', -1.15, 0.64, 1.7, 65),
    summary: field('No result', 0.64, 0.64, 0.53, 22)
  };
  const previous = new Map();
  return {
    summary: nodes.summary,
    render(view) {
      const text = { badge: view.badge, history: view.historyText, time: view.timeText,
        age: [view.ageText, view.freshnessText].filter(Boolean).join(' - '),
        reason: view.reasonText + (view.suggestionText ? ' - ' + view.suggestionText : ''),
        scope: view.scopeText, summary: view.detectionsText };
      for (const [key, value] of Object.entries(text)) {
        if (previous.get(key) !== value) {
          nodes[key].setAttribute('text', 'value', value);
          previous.set(key, value);
        }
      }
      if (previous.get('tone') !== view.tone) {
        nodes.badge.setAttribute('text', 'color', COLORS[view.tone] ?? COLORS.waiting);
        previous.set('tone', view.tone);
      }
    }
  };
}
