import { findPublishedVersion } from './published-version.ts';

const [image, version] = process.argv.slice(2);

if (image === undefined || version === undefined || process.argv.length !== 4)
{
  throw new Error('Run it as node apps/checker/release/check-unpublished-version.ts <image> <version>.');
}

const username = process.env['ACTOR'];
const password = process.env['GITHUB_TOKEN'];

if (username === undefined || password === undefined)
{
  throw new Error('ACTOR and GITHUB_TOKEN name the credentials the registry is asked with.');
}

const lookup = await findPublishedVersion({
  image: image,
  version: version,
  username: username,
  password: password,
  fetch: fetch,
});

// GitHub Actions shows a line of the form ::error:: as an annotation of the step.
switch (lookup.kind)
{
  case 'published':
    console.log(
      `::error::${image}:${version} is already published; a checker version is published once. Cut a new tag.`,
    );
    process.exitCode = 1;
    break;
  case 'unclear':
    console.log(
      `::error::The registry did not say whether ${image}:${version} is published, so the publish stops: ${lookup.answer}`,
    );
    process.exitCode = 1;
    break;
  case 'unpublished':
    console.log(`${image}:${version} is not published yet.`);
    break;
}
