import { z } from "zod";
import {
  AgentsInstructionFileSchema,
  AgentsInstructionSetSchema,
  SkillCategorySchema,
  SkillManifestSchema,
  SkillSourceTypeSchema,
  type AgentsInstructionSet,
  type SkillCategory,
  type SkillManifest,
  type SkillSourceType,
} from "../shared/contracts.ts";

export {
  AgentsInstructionFileSchema,
  AgentsInstructionSetSchema,
  SkillCategorySchema,
  SkillManifestSchema,
  SkillSourceTypeSchema,
  type AgentsInstructionSet,
  type SkillCategory,
  type SkillManifest,
  type SkillSourceType,
};

export const SkillSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/,
    "Skill slug must be 3-64 lowercase letters, numbers, or hyphens.",
  );

export const SkillInstallInputSchema = z.object({
  slug: SkillSlugSchema,
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).optional().default(""),
  category: SkillCategorySchema.optional().default("custom"),
  triggers: z.array(z.string().trim().min(1).max(80)).max(32).optional().default([]),
  tags: z.array(z.string().trim().min(1).max(60)).max(32).optional().default([]),
  tools: z.array(z.string().trim().min(1).max(80)).max(32).optional().default([]),
  version: z.string().trim().min(1).max(32).optional().default("1.0.0"),
  instructions: z.string().trim().min(10, "Skill instructions must be at least 10 characters.").max(32_000),
  scope: z.enum(["workspace", "user"]).optional().default("workspace"),
});

export type SkillInstallInput = z.infer<typeof SkillInstallInputSchema>;

export const SkillToggleInputSchema = z.object({
  slug: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
});

export type SkillToggleInput = z.infer<typeof SkillToggleInputSchema>;

export interface SkillRegistryStats {
  totalSkills: number;
  enabledSkills: number;
  lastReloadAt: string | null;
  watchActive: boolean;
  watchedPaths: string[];
  reloadCount: number;
}
