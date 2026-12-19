/** The pattern of a valid `<owner>/<name>` of a GitHub repository, with the groups `owner` and `name`. */
export const NAME_WITH_OWNER =
  /^(?<owner>[A-Za-z0-9][A-Za-z0-9._-]*)\/(?<name>(?!\.\.?$)[A-Za-z0-9._][A-Za-z0-9._-]*)$/u;
