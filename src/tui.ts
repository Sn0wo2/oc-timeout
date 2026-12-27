import { Plugin } from "@opencode/plugin/tui"

export default Plugin.define({
  id: "oc-timeout",
  setup(ctx) {
    const { seconds = 1800, permission = "once" } = ctx.options
    if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > 2_147_483)
      throw new Error(`oc-timeout: invalid "seconds" option: ${JSON.stringify(seconds)}`)
    if (typeof permission !== "boolean" && permission !== "once" && permission !== "always" && permission !== "reject")
      throw new Error(`oc-timeout: invalid "permission" option: ${JSON.stringify(permission)}`)

    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const cancel = (key: string) => {
      clearTimeout(timers.get(key))
      timers.delete(key)
    }
    const schedule = (key: string, run: () => Promise<void>) => {
      cancel(key)
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key)
          run().catch((error) => console.error("[oc-timeout]", error))
        }, seconds * 1000),
      )
    }

    const stops = [
      ctx.data.on("form.created", ({ data: { form } }) => {
        if (form.metadata?.kind !== "question") return
        schedule(`form:${form.id}`, async () => {
          const location = ctx.location ?? ctx.data.location.default()
          await ctx.data.session.form.sync(form.sessionID, location)
          if (!ctx.data.session.form.list(form.sessionID, location)?.some((item) => item.id === form.id)) return
          if (!form.fields.length) return
          const answer: Record<string, string | string[]> = {}
          for (const field of form.fields) {
            if (field.type !== "string" && field.type !== "multiselect") return
            if (field.type === "multiselect" && (field.minItems ?? 0) > 1) return
            const first = field.options?.[0]
            if (first === undefined) return
            answer[field.key] = field.type === "multiselect" ? [first.value] : first.value
          }
          await ctx.data.session.form.reply({ sessionID: form.sessionID, formID: form.id, answer }, location)
        })
      }),
      ctx.data.on("form.replied", ({ data: { id } }) => cancel(`form:${id}`)),
      ctx.data.on("form.cancelled", ({ data: { id } }) => cancel(`form:${id}`)),
    ]

    if (permission) {
      const decision = permission === true ? "once" : permission
      stops.push(
        ctx.data.on("permission.asked", ({ data: { id, sessionID } }) => {
          schedule(`permission:${sessionID}:${id}`, async () => {
            await ctx.data.session.permission.sync(sessionID)
            if (!ctx.data.session.permission.list(sessionID)?.some((item) => item.id === id)) return
            await ctx.client.permission.reply({ sessionID, requestID: id, decision })
          })
        }),
        ctx.data.on("permission.replied", ({ data: { sessionID, requestID } }) =>
          cancel(`permission:${sessionID}:${requestID}`),
        ),
      )
    }

    return () => {
      for (const stop of stops) stop()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  },
})
