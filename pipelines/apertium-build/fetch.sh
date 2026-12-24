#!/bin/sh
# fetch NAME VERSION SHA256: the source Apertium released, in /src.
set -eu
curl -fsSL "https://github.com/apertium/$1/releases/download/v$2/$1-$2.tar.bz2" -o /tmp/source.tar.bz2
echo "$3  /tmp/source.tar.bz2" | sha256sum -c -
mkdir /src
tar -xf /tmp/source.tar.bz2 -C /src --strip-components=1
rm /tmp/source.tar.bz2
