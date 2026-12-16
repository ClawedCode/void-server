// Calendar plugin: server entry. Local events (title, time, optional notes) kept in data/void-plugin-calendar with
// their time zone; upcoming ones offered to chat (chatContext capability) when a message is about time; a passed
// event becomes a memory only when the owner clicks Remember; iCalendar import and export; remote calendars the
// owner subscribes to, fetched through the web capability, by hand or on a schedule they choose (schedule
// capability), their addresses kept as secrets (secrets capability). See README.md.
const { createEventStore } = require('./store')
const { registerCalendarContext } = require('./context')
const { createRouter } = require('./routes')
const { createSubscriptions, JOB } = require('./subscriptions')

module.exports = function calendarPlugin (app, ctx) {
  const { express, chatContext, web, schedule, secrets } = ctx.services
  if (!web || !schedule || !secrets) throw new Error('void-plugin-calendar needs the web, schedule and secrets capabilities')
  const store = createEventStore({ file: ctx.lib.resolveInside(ctx.dataDir, 'events.json'), lib: ctx.lib })
  const subscriptions = createSubscriptions({ dir: ctx.lib.resolveInside(ctx.dataDir, 'subscriptions'), lib: ctx.lib, web, secrets, zone: store.zone, audit: ctx.audit, log: ctx.log.info })
  registerCalendarContext({ chatContext, store, subscriptions })
  // One job for every subscription; it does nothing until the owner sets a schedule on one
  schedule.register({ ...JOB, run: ({ signal, log }) => subscriptions.runDue({ signal, log }) })
  app.use(ctx.apiPath, createRouter({ express, store, subscriptions, schedule, lib: ctx.lib, audit: ctx.audit, requireOwner: ctx.guards.requireOwner }))
  ctx.log.info(`📅 Calendar API mounted at ${ctx.apiPath}`)
}
