import { AppService } from "@meghjs/core";
import { Role } from "../models/role.model";
import { User } from "../models/user.model";

const DAY = 86_400_000;

@AppService
export class DashboardService {
  async stats() {
    const since = new Date(Date.now() - 13 * DAY);
    since.setHours(0, 0, 0, 0);

    const [total, active, roles, recent, perRole, newUsers] = await Promise.all([
      User.count(),
      User.where("is_active", true).count(),
      Role.count(),
      User.with("roles").latest().limit(5).get(),
      Role.withCount("users").orderBy("name").get(),
      User.where("created_at", ">=", since).get(),
    ]);

    return {
      total,
      active,
      inactive: total - active,
      roles,
      recent,
      perRole,
      signups: signupsPerDay(newUsers.map((u) => u.created_at), since),
    };
  }
}

/** Sign-ups for each of the last 14 days, oldest first, for the bar chart. */
function signupsPerDay(dates: Date[], since: Date) {
  const days = Array.from({ length: 14 }, (_, i) => {
    const day = new Date(since.getTime() + i * DAY);
    return { label: day.toLocaleDateString("en", { month: "short", day: "numeric" }), count: 0 };
  });
  for (const date of dates) {
    const index = Math.floor((new Date(date).getTime() - since.getTime()) / DAY);
    if (index >= 0 && index < days.length) days[index].count++;
  }
  const max = Math.max(1, ...days.map((d) => d.count));
  return days.map((d) => ({ ...d, percent: Math.round((d.count / max) * 100) }));
}
