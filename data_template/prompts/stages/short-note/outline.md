{{! Stage 1: plan the note. The reply is parsed as JSON and passed to the draft stage. }}
Plan a short note about the topic below{{#audience}} for {{audience}}{{/audience}}.

Topic: {{topic}}

Reply with JSON only, in this shape:
{"title": "A short title", "points": ["First point", "Second point", "Third point"]}

Give three to five points. Each point is one plain sentence.
