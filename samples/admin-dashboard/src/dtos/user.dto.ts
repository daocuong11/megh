import { Allow, IsEmail, IsNotEmpty, IsOptional, MaxLength, MinLength } from "@meghjs/core";

/** The admin's create / edit user form. */
export class UserForm {
  @IsNotEmpty({ message: "Enter a name." })
  @MaxLength(100, { message: "Keep the name under 100 characters." })
  name!: string;

  @IsEmail({}, { message: "Enter a valid email address." })
  email!: string;

  /** Required when creating; leave blank when editing to keep the current one. */
  @IsOptional()
  @MinLength(8, { message: "Use at least 8 characters." })
  password?: string;

  /** Checkboxes: absent, one id, or a list. Normalised with idList(). */
  @Allow()
  roles?: string | string[];

  /** Checkbox: "on" or absent. */
  @Allow()
  is_active?: string;
}

/** The logged-in user's own profile form. */
export class ProfileForm {
  @IsNotEmpty({ message: "Enter your name." })
  @MaxLength(100, { message: "Keep the name under 100 characters." })
  name!: string;

  @IsEmail({}, { message: "Enter a valid email address." })
  email!: string;

  @IsOptional()
  @MinLength(8, { message: "Use at least 8 characters." })
  password?: string;

  @Allow()
  password_confirmation?: string;

  /** Needed to change the email or the password. */
  @Allow()
  current_password?: string;
}
