import { Plugin } from "@opencode/plugin/tui"

export default Plugin.define({
  id: "oc-timeout",
  setup(ctx) {
    const rawSeconds: unknown = ctx.options.seconds
    if (
      rawSeconds !== undefined &&
      (typeof rawSeconds !== "number" || !Number.isInteger(rawSeconds) || rawSeconds < 1 || rawSeconds > 2_147_483)
    )
      throw new Error(`oc-timeout: invalid "seconds" option: ${JSON.stringify(rawSeconds)}`)
    const seconds = rawSeconds ?? 1800

    const rawPermission: unknown = ctx.options.permission
    if (
      rawPermission !== undefined &&
      rawPermission !== true &&
      rawPermission !== false &&
      rawPermission !== "once" &&
      rawPermission !== "always" &&
      rawPermission !== "reject"
    )
      throw new Error(`oc-timeout: invalid "permission" option: ${JSON.stringify(rawPermission)}`)
    const permissionDecision =
      rawPermission === false
        ? undefined
        : rawPermission === "always" || rawPermission === "reject"
          ? rawPermission
          : "once"

    const questionTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const permissionTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const cancel = (timers: Map<string, ReturnType<typeof setTimeout>>, key: string) => {
      clearTimeout(timers.get(key))
      timers.delete(key)
    }
    const schedule = (timers: Map<string, ReturnType<typeof setTimeout>>, key: string, run: () => Promise<void>) => {
      cancel(timers, key)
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
        schedule(questionTimers, form.id, async () => {
          const location = ctx.location ?? ctx.data.location.default()
          await ctx.data.session.form.sync(form.sessionID, location)
          if (!ctx.data.session.form.list(form.sessionID, location)?.some((item) => item.id === form.id)) return
          if (!form.fields.length) return
          const answer: Record<string, string | string[]> = {}
          for (const field of form.fields) {
            if (
              (field.type !== "string" && field.type !== "multiselect") ||
              !field.options?.length ||
              (field.type === "multiselect" && (field.minItems ?? 0) > 1)
            )
              return
            const first = field.options[0]
            if (first === undefined) return
            answer[field.key] = field.type === "multiselect" ? [first.value] : first.value
          }
          await ctx.data.session.form.reply({ sessionID: form.sessionID, formID: form.id, answer }, location)
        })
      }),
      ctx.data.on("form.replied", ({ data: { id } }) => cancel(questionTimers, id)),
      ctx.data.on("form.cancelled", ({ data: { id } }) => cancel(questionTimers, id)),
    ]

    if (permissionDecision) {
      stops.push(
        ctx.data.on("permission.asked", ({ data: { id, sessionID } }) => {
          const key = `${sessionID}:${id}`
          schedule(permissionTimers, key, async () => {
            await ctx.data.session.permission.sync(sessionID)
            if (!ctx.data.session.permission.list(sessionID)?.some((item) => item.id === id)) return
            await ctx.client.permission.reply({ sessionID, requestID: id, decision: permissionDecision })
          })
        }),
        ctx.data.on("permission.replied", ({ data: { sessionID, requestID } }) =>
          cancel(permissionTimers, `${sessionID}:${requestID}`),
        ),
      )
    }

    return () => {
      for (const stop of stops) stop()
      for (const timer of questionTimers.values()) clearTimeout(timer)
      for (const timer of permissionTimers.values()) clearTimeout(timer)
    }
  },
})
