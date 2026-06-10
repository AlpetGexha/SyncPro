const https = require('https');

function bbRequest(path, user, password) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${user}:${password}`).toString('base64');
    const url = `https://api.bitbucket.org/2.0${path}`;
    https.get(url, {
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
      },
    }, res => {
      let data = '';
      res.on('data', chunk => (data += chunk));
      res.on('end', () => {
        if (res.statusCode >= 400) {
          reject(new Error(`Bitbucket API ${res.statusCode}: ${data}`));
          return;
        }
        resolve(JSON.parse(data));
      });
    }).on('error', reject);
  });
}

/**
 * Fetch all pull requests from a Bitbucket repo.
 */
async function fetchBitbucketPRs(workspace, repo, user, password) {
  const prs = [];
  let url = `/repositories/${workspace}/${repo}/pullrequests?state=MERGED&state=OPEN&state=DECLINED&pagelen=50`;

  while (url) {
    const page = await bbRequest(url, user, password);
    for (const pr of page.values) {
      prs.push({
        number: pr.id,
        title: pr.title,
        body: pr.description || '',
        authorLogin: pr.author?.account_id || pr.author?.nickname || '',
        authorName: pr.author?.display_name || '',
        state: pr.state.toLowerCase(),
        createdAt: pr.created_on,
        mergedAt: pr.updated_on || null,
      });
    }
    url = page.next ? page.next.replace('https://api.bitbucket.org/2.0', '') : null;
  }

  return prs;
}

module.exports = { fetchBitbucketPRs };
