# Payload of the MTA module `arc1-mcp-server`

Empty in the repository. `mbt build` fills it with a closed list of files (`scripts/ci/stage-mta-server.mjs`) and packs
only this folder. This file keeps the folder in the repository, because `mbt validate` wants the module path to exist;
it stays out of the archive.
