{{! Stage 2: write the note from the outline. }}
Write a short note about the topic below{{#audience}} for {{audience}}{{/audience}}.

Topic: {{topic}}

Follow this outline, in order:
Title: {{stages.outline.output.title}}
{{#stages.outline.output.points}}
- {{.}}
{{/stages.outline.output.points}}

Start with the title on its own line. Keep the note under 200 words, in plain sentences.
