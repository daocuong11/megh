import { IsNotEmpty, IsOptional, Matches, MaxLength } from "@meghjs/core";

export class PermissionForm {
  @IsNotEmpty({ message: "Enter a name." })
  @MaxLength(100, { message: "Keep the name under 100 characters." })
  name!: string;

  @Matches(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/, {
    message: "Lowercase words separated by dots, e.g. reports.export.",
  })
  @MaxLength(100, { message: "Keep the slug under 100 characters." })
  slug!: string;

  @IsOptional()
  @MaxLength(500, { message: "Keep the description under 500 characters." })
  description?: string;
}
