import { AppService, Model } from "@meghjs/core";
import { hashPassword } from "../auth/password";
import type { UserForm } from "../dtos/user.dto";
import { User } from "../models/user.model";

export interface UserFilters {
  q?: string;
  role?: string;
  page?: number;
}

export interface UserInput extends UserForm {
  roleIds: number[];
  active: boolean;
}

@AppService
export class UserService {
  /** A page of users with their roles, searched by name or email, filtered by role. */
  list({ q, role, page }: UserFilters) {
    const query = User.with("roles").orderBy("id", "desc");
    if (q) {
      const like = `%${q}%`;
      query.where((eb) => eb.or([eb("name", "like", like), eb("email", "like", like)]));
    }
    if (role) query.whereHas("roles", (r) => r.where("slug", role));
    return query.paginate({ page: page || 1, perPage: 10 });
  }

  find(id: number) {
    return User.with("roles").where("id", id).firstOrFail();
  }

  /** Create a user and give them roles, in one transaction. */
  async create(input: UserInput) {
    return Model.transaction(async () => {
      const user = await User.create({
        name: input.name,
        email: input.email.toLowerCase(),
        password: await hashPassword(input.password!),
        is_active: input.active,
      });
      await user.related("roles").sync(input.roleIds);
      return user;
    });
  }

  /** Update the details, the password only when a new one was typed, and the roles. */
  async update(id: number, input: UserInput) {
    return Model.transaction(async () => {
      const user = await User.findOrFail(id);
      user.fill({ name: input.name, email: input.email.toLowerCase(), is_active: input.active });
      if (input.password) user.password = await hashPassword(input.password);
      await user.save();
      await user.related("roles").sync(input.roleIds);
      return user;
    });
  }

  async delete(id: number) {
    const user = await User.findOrFail(id);
    await Model.transaction(async () => {
      await user.related("roles").detach();
      await user.delete();
    });
    return user;
  }
}
