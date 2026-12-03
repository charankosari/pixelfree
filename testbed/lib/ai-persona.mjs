// AI-driven shoppers: Claude plays a made-up person and decides, screen by screen, what to tap.
// The driver still records exactly what was done, so verification works the same way as for
// scripted personas. Needs Anthropic credentials (`ant auth login`, or ANTHROPIC_API_KEY).

const SKETCHES = [
  'a college student on a tight budget who compares several products before deciding, and often changes their mind',
  'a busy parent ordering in a hurry between meetings; impatient, goes straight for what they need',
  'an elderly first-time online shopper who is unsure, taps things to see what they do, and goes back often',
  'someone who distrusts apps: browses but abandons as soon as card details are requested',
  'a power user who scrolls through everything, saves items for later, and buys one thing',
  'a person whose taps keep failing; they get annoyed and tap the same button repeatedly',
  'a gift buyer who looks at many products quickly then buys the last one they saw',
];

const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    thought: { type: 'string', description: 'One short sentence, in character, about why.' },
    action: { type: 'string', description: 'Exactly one of the action names offered.' },
  },
  required: ['thought', 'action'],
  additionalProperties: false,
};

export async function createAiPersona({ rng, model = 'claude-opus-5-5', effort = 'low', log = () => {} }) {
  let Anthropic;
  try {
    ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
  } catch {
    throw new Error('AI personas need @anthropic-ai/sdk: run `pnpm install` in the repo root.');
  }
  const client = new Anthropic();
  const sketch = SKETCHES[Math.floor(rng() * SKETCHES.length)];
  const system =
    `You are role-playing a mobile shopping app user for a QA test: ${sketch}. ` +
    'You just installed a small shop app. It starts like any app: a welcome screen, a privacy choice ' +
    '(allow_replay / analytics_only / no_thanks), a request to allow notifications (which may open the ' +
    "Android system dialog: system_allow / system_deny), and an optional sign-up form, then the shop. " +
    'Each turn you see which screen is open and the actions you can take. ' +
    'Pick the next action this person would realistically take. Behave like a human, not a tester: ' +
    'do not try every button. Choose "quit" when this person would close the app. ' +
    'Sessions are usually 4 to 15 actions long.';
  const history = [];

  return {
    name: 'ai',
    about: `AI shopper (${model}): ${sketch}`,
    decidesOnboarding: true,
    maxSteps: 26,
    async next(screen, avail) {
      const names = avail.map((a) => a.name);
      const prompt =
        `Screen: ${screen}\n` +
        (history.length ? `What you did so far: ${history.join(' → ')}\n` : 'You just opened the app.\n') +
        `Actions available: ${names.join(', ')}\n` +
        'Reply with your choice.';
      const res = await client.beta.messages.create({
        model,
        max_tokens: 2000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort, format: { type: 'json_schema', schema: DECISION_SCHEMA } },
        system,
        messages: [{ role: 'user', content: prompt }],
      });
      if (res.stop_reason === 'refusal') {
        log(`  ai: model declined (${res.stop_details?.category ?? 'unknown'}); quitting`);
        return avail.find((a) => a.name === 'quit');
      }
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      let choice;
      try {
        choice = JSON.parse(text);
      } catch {
        choice = null;
      }
      const action = avail.find((a) => a.name === choice?.action);
      if (!action) {
        log(`  ai: unusable reply ${JSON.stringify(text).slice(0, 120)}; going back`);
        return avail.find((a) => a.name === 'back');
      }
      log(`  ai: "${choice.thought}" → ${action.name}`);
      history.push(`${screen}:${action.name}`);
      return action;
    },
  };
}
