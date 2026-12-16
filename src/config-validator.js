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

  // Matched as a substring, so a blank name would match every author.
  const names = [].concat(config.filter.commitAuthorName);
  if (names.some(name => typeof name !== 'string' || !name.trim())) {
    throw new Error('config.json filter.commitAuthorName must list non-blank names only');
  }
}

module.exports = { validateConfig };
