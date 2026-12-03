import { AppService, Model } from "@meghjs/core";
import { hashPassword, verifyPassword } from "../auth/password";
import type { RegisterForm } from "../dtos/auth.dto";
import { DEFAULT_ROLE, Role } from "../models/role.model";
import { User } from "../models/user.model";

@AppService
export class AuthService {
  /**
   * The user with this email and password, or null. Deactivated accounts
   * can't log in. Unknown email and wrong password look the same to the
   * caller, so the form can't be used to find out who has an account.
   */
  async attempt(email: string, password: string) {
    const user = await User.findBy("email", email.toLowerCase());
    const ok = await verifyPassword(password, user?.password);
    if (!user || !ok || !user.is_active) return null;
    user.last_login_at = new Date();
    await user.save();
    return user;
  }

  emailTaken(email: string, exceptId?: number) {
    const q = User.where("email", email.toLowerCase());
    if (exceptId) q.where("id", "!=", exceptId);
    return q.exists();
  }

  /** Sign up: a new active user with the default role, in one transaction. */
  async register(form: RegisterForm) {
    return Model.transaction(async () => {
      const user = await User.create({
        name: form.name,
        email: form.email.toLowerCase(),
        password: await hashPassword(form.password),
      });
      const role = await Role.findBy("slug", DEFAULT_ROLE);
      if (role) await user.related("roles").attach(role.id);
      return user;
    });
  }
}
