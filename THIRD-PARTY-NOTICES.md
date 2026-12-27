# Third-party notices

## Adobe Core 14 font metrics

`src/text/standard-metrics.ts` contains character widths derived from the Adobe Core 14 AFM files:

> Copyright (c) 1985, 1987, 1989, 1990, 1991, 1992, 1993, 1997 Adobe Systems Incorporated. All Rights Reserved.
>
> This file and the 14 PostScript(R) AFM files it accompanies may be used, copied, and distributed for any purpose and
> without charge, with or without modification, provided that all copyright notices are retained; that the AFM files are
> not distributed without this file; that all modifications to this file or any of the AFM files are prominently noted in
> the modified file(s); and that this paragraph is not modified. Adobe Systems has no responsibility or obligation to
> support the use of the AFM files.

Modification: only the widths of WinAnsi characters, the ascender and the descender were kept, in another format.

## Runtime dependencies

`fontkit`, `linebreak`, `bidi-js` and `fflate`, and the packages they depend on, are MIT licensed. They are installed
separately and are not part of this package.

## Development only

The Noto fonts in `test/fonts` use the SIL Open Font License 1.1 (`test/fonts/OFL.txt`). They are not published to npm.
