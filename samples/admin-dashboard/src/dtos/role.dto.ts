import { Allow, IsNotEmpty, IsOptional, Matches, MaxLength } from "@meghjs/core";

export class RoleForm {
  @IsNotEmpty({ message: "Enter a name." })
  @MaxLength(100, { message: "Keep the name under 100 characters." })
  name!: string;

  @Matches(/^[a-z][a-z0-9-]*$/, { message: "Lowercase letters, digits and dashes, starting with a letter." })
  @MaxLength(100, { message: "Keep the slug under 100 characters." })
  slug!: string;

  @IsOptional()
  @MaxLength(500, { message: "Keep the description under 500 characters." })
  description?: string;

  /** Checkboxes: absent, one id, or a list. Normalised with idList(). */
  @Allow()
  permissions?: string | string[];
}
