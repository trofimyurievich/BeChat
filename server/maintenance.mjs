// Background work must survive a busy or full database. Keep request errors visible
// to callers and do not suppress unexpected programming errors in scheduled jobs.
export function scheduleDatabaseTask(label, period, task) {
  const timer = setInterval(async () => {
    try {
      await task();
    } catch (error) {
      if (error.code !== "ERR_SQLITE_ERROR") throw error;
      console.error("BeChat", label, "SQLite", error.errcode, "— проверьте том и блокировки. Повтор по расписанию.");
    }
  }, period);
  timer.unref();
  return timer;
}
