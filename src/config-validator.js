function validateConfig(config) {
  const required = [
    ['source.repoPath',          config?.source?.repoPath],
    ['target.owner',             config?.target?.owner],
    ['target.repo',              config?.target?.repo],
    ['filter.commitAuthorName',  config?.filter?.commitAuthorName],
    ['githubIdentity.name',      config?.githubIdentity?.name],
  ];

  for (const [key, value] of required) {
    const missing = Array.isArray(value) ? value.length === 0 : !value;
    if (missing) throw new Error(`config.json is missing required field: ${key}`);
  }
}

module.exports = { validateConfig };
