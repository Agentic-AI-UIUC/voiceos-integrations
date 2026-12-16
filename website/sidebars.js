module.exports = {
  workflow: [
    'index',
    {type: 'category', label: 'About this trial', items: ['trial/docusaurus']},
    {
      type: 'category',
      label: 'For humans',
      link: {type: 'doc', id: 'humans/index'},
      items: ['humans/lessons', 'humans/contributing'],
    },
    {
      type: 'category',
      label: 'For agents',
      link: {type: 'doc', id: 'agents/index'},
      items: [
        {
          type: 'category',
          label: 'General',
          items: [
            'agents/general/pitfalls',
            'agents/general/live-testing',
            'agents/general/voiceos-install-and-refresh',
            'agents/general/composio',
          ],
        },
        {type: 'category', label: 'Eventbrite', items: ['agents/eventbrite/pitfalls']},
        'agents/docusaurus',
      ],
    },
    {
      type: 'category',
      label: 'My workflow (optional)',
      link: {type: 'doc', id: 'workflow/index'},
      items: ['workflow/agent-team'],
    },
  ],
};
