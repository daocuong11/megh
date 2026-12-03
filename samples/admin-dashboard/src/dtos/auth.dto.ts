import { IsEmail, IsNotEmpty, MaxLength, MinLength } from "@meghjs/core";

export class LoginForm {
  @IsEmail({}, { message: "Enter a valid email address." })
  email!: string;

  @IsNotEmpty({ message: "Enter your password." })
  password!: string;
}

export class RegisterForm {
  @IsNotEmpty({ message: "Enter your name." })
  @MaxLength(100, { message: "Keep the name under 100 characters." })
  name!: string;

  @IsEmail({}, { message: "Enter a valid email address." })
  email!: string;

  @MinLength(8, { message: "Use at least 8 characters." })
  password!: string;

  @IsNotEmpty({ message: "Repeat the password." })
  password_confirmation!: string;
}
