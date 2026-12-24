// The page's modules come joined in two files (app/services/combined_scripts.py), so a stack
// printed by a suite names lines of those. joinedPlaces reads the two files once and answers a
// function that names each module and its own line in a text instead.
export const JOINED_FILES = ['combined/sign-in.js', 'combined/workspace.js'];
const DEFINITION = /^scripts\.define\("(?<module>[^"]+)", (?<lineBefore>\d+), /;
const JOINED_PLACE = /(?<file>combined\/(?:sign-in|workspace)\.js):(?<line>\d+)/g;
const VERSION = /\/static\/v\/(?<version>[0-9a-f]+)\//;

export function placesIn(text) {
  return text.split('\n').map(line => DEFINITION.exec(line)).filter(found => found !== null)
    .map(found => ({module: found.groups.module, lineBefore: Number(found.groups.lineBefore)}));
}

export function nameJoinedPlaces(text, places) {
  return text.replaceAll(JOINED_PLACE, (written, file, line) => {
    const above = places.get(file).filter(({lineBefore}) => lineBefore < Number(line));
    // The file's own first line belongs to no module.
    if (above.length === 0) return written;
    const {module, lineBefore} = above.at(-1);
    return `${module}:${Number(line) - lineBefore}`;
  });
}

export async function joinedPlaces(origin) {
  const {version} = VERSION.exec(await (await fetch(origin)).text()).groups;
  const texts = await Promise.all(JOINED_FILES.map(async file => (await fetch(`${origin}/static/v/${version}/js/${file}`)).text()));
  const places = new Map(JOINED_FILES.map((file, index) => [file, placesIn(texts[index])]));
  return text => nameJoinedPlaces(text, places);
}
