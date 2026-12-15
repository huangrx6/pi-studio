// Standalone mock-provider fixture. The drawing is painted offscreen in QA only.
export async function illustrationPng(page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1152;
    canvas.height = 648;
    const c = canvas.getContext('2d');
    const theme = getComputedStyle(document.documentElement);
    const token = name => theme.getPropertyValue('--' + name).trim();
    const ink = token('sketch-ink'), snow = token('on-button'), red = token('scheme-amber');
    const gold = token('permission-full-icon'), ochre = token('scheme-gold'), teal = token('scheme-teal');
    const mix = (a, amount, b) => 'color-mix(in srgb, ' + a + ' ' + amount + '%, ' + b + ')';
    const paper = mix(ochre, 7, snow), cream = mix(gold, 24, paper), peach = mix(red, 40, cream);
    const fur = mix(red, 29, ink), copper = mix(gold, 65, red), wine = mix(red, 60, ink);
    const jade = mix(teal, 49, ink);
    const mist = mix(teal, 9, paper), rock = mix(teal, 30, paper), straw = mix(ochre, 55, paper);
    c.lineJoin = c.lineCap = 'round';
    function paint(path, fill, stroke, width = 2) {
      if (fill) { c.fillStyle = fill; c.fill(path); }
      if (stroke) { c.lineWidth = width; c.strokeStyle = stroke; c.stroke(path); }
    }
    const path = (d, ...args) => paint(new Path2D(d), ...args);
    function oval(x, y, rx, ry, ...args) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
      paint(p, ...args);
    }
    function mirror(draw) {
      draw();
      c.save(); c.translate(1152, 0); c.scale(-1, 1);
      draw();
      c.restore();
    }
    function wash(top, bottom, ...colors) {
      const gradient = c.createLinearGradient(0, top, 0, bottom);
      colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
      return gradient;
    }
    function cloud(x, y, size, fill, stroke) {
      c.save(); c.translate(x, y); c.scale(size, size);
      path('M0 0 H65 C43 -6 60 -31 79 -19 C73 -59 136 -62 133 -29 C149 -41 174 -18 151 -12 H243 L93 0Z', fill, stroke);
      path('M83 -12 C123 6 142 -43 107 -40 C92 -40 92 -20 108 -26 M41 10 H133', null, stroke, 2.4);
      c.restore();
    }

    // Mist over the two river banks.
    c.fillStyle = wash(0, 648, cream, paper, mist, paper); c.fillRect(0, 0, 1152, 648);
    oval(576, 284, 261, 261, wash(23, 495, mix(gold, 36, paper), cream, paper), straw);
    oval(576, 284, 252, 252, null, paper, 3);
    oval(576, 284, 227, 227, null, straw, 1);
    for (let i = 0; i < 48; i++) {
      c.save(); c.translate(576, 284); c.rotate(i * Math.PI / 24);
      path(i % 3 ? 'M0 -245V-235' : 'M0 -247 4 -239 0 -231 -4 -239Z', straw, straw, 1.5);
      c.restore();
    }
    path('M0 204 Q62 222 88 289 L109 273 137 314 190 227 210 199 228 258 240 243 324 335 435 492 0 557Z M1152 106 1088 217 1049 187 974 322 942 274 909 308 856 193 761 350 704 519 1152 518Z', wash(190, 475, rock, paper));
    path('M210 199 207 254 178 281 159 353 137 314 190 227Z M856 193 849 274 800 332 788 301Z M1049 187 1028 266 1042 252 951 351Z', mist);
    path('M0 311 Q26 269 72 321 L97 315 176 409 244 379 280 302 304 293 338 369 368 342 485 530 0 587Z M1152 241 1101 314 1094 307 1045 368 1015 347 981 383 946 365 848 438 775 588 1152 542Z', wash(246, 470, mix(jade, 55, paper), mist));
    path('M304 293 280 365 308 340 261 423 280 408 238 462 266 367 244 379 280 302Z M1152 241 1064 410 1073 369 1012 450 1023 383Z', rock);
    path('M0 450 Q155 510 386 474 Q239 498 211 526 Q634 436 1152 482 V648 H0Z', wash(453, 599, paper, mist));
    path('M0 366 29 342 57 357 78 397 94 398 139 471 260 489 106 481 160 496 0 477Z M1152 425 1112 396 1070 417 1038 471 907 489 1123 487 1043 507 1152 506Z', wash(342, 498, jade, rock));
    path('M50 353 L66 357 104 448 135 470 104 466 74 433Z M1112 396 1093 447 1042 481 1070 417Z', mist);
    for (const [x, y, size] of [[24,343,1.2],[65,371,.75],[77,398,.48],[1112,404,.86],[1131,403,1.28],[1085,417,.53]]) {
      c.save(); c.translate(x, y); c.scale(size, size);
      path('M-2 4 L0 -68 3 1 M0 -68 L-14 -47 -4 -49 -18 -31 -8 -35 -22 -15 -8 -18 -27 -5 0 -12 30 -9 9 -21 21 -18 8 -32 16 -31 5 -46 11 -44Z', mix(jade, 75, rock));
      c.restore();
    }
    cloud(-34, 110, 1.1, paper, straw);
    cloud(176, 303, .72, paper, straw);
    cloud(894, 131, 1.1, paper, straw);
    cloud(831, 157, .56, paper, straw);
    cloud(1041, 303, .68, paper, straw);
    for (const [x, y, size] of [[161,191,.74],[197,217,.5],[908,59,.74],[861,87,.42]]) {
      c.save(); c.translate(x, y); c.scale(size, size);
      path('M-26 -9 Q-9 -12 0 -3 Q5 -12 21 -15 Q5 -7 0 4 Q-8 -5 -26 -9', jade);
      c.restore();
    }
    path('M0 623 Q110 598 236 630 T431 623 M824 643 Q921 617 1152 621 M965 584 Q1000 581 1056 585 M14 497 Q48 494 67 497', null, rock, 3);
    // Ribbon and embroidered robe.
    path('M674 485 C761 358 824 492 960 397 Q935 433 901 457 Q933 454 988 449 C831 566 783 449 696 535 Z', wash(432, 533, red, wine), wine, 4);
    path('M741 449 Q784 423 862 439 Q782 437 739 471Z', copper);
    path('M719 491 C780 443 840 528 937 475 Q880 519 802 502 Q739 495 719 523Z', wine);
    path('M307 660 C321 547 404 539 490 487 H662 C748 539 831 547 845 660Z', wash(499, 648, teal, jade), ink, 6);
    mirror(() => {
      path('M338 590 Q398 531 487 546 M354 578 Q387 583 383 650 M371 563 Q412 592 400 650', null, gold, 3);
      path('M403 643 Q480 655 465 619 C453 587 411 608 430 625 Q438 632 447 619 M409 594 Q454 560 476 608 Q489 586 506 615 Q513 636 474 642', null, straw, 3);
      path('M359 597 Q325 632 322 647 L364 628Z', jade);
      oval(416, 571, 7, 7, gold, ink);
    });
    path('M446 504 483 487 621 653 560 653Z', cream, ink, 4);
    path('M717 509 650 484 534 661 593 661Z', gold, ink, 4);
    path('M480 532 574 649 M662 525 560 658', null, ochre, 3);
    path('M670 529 609 613 M620 567 570 641', null, cream, 5);
    path('M457 403 Q491 432 676 419 Q727 414 726 450 L710 477 Q750 497 694 523 Q623 551 565 577 Q487 538 450 527 Q425 511 430 464Z', red, ink, 6);
    path('M440 466 Q589 522 701 466 Q577 539 506 508 L557 533 Q484 522 440 466Z M583 551 Q675 496 701 506Z', wine);
    path('M464 521 Q527 541 565 562 Q655 518 666 519', null, copper, 4);

    // Swept mane, scalloped ears and a pale heart-shaped face.
    path('M391 257 Q388 132 504 104 Q471 103 462 72 Q523 89 565 51 L547 82 Q598 33 661 42 Q618 64 613 84 Q705 58 737 99 L669 103 Q754 123 769 242 Q740 334 721 388 L739 407 Q577 496 407 407 L427 389Z', fur, ink, 6);
    path('M413 222 Q410 152 541 114 L512 108 Q579 86 604 57 L584 97 Q653 81 682 88 Q635 95 627 111 Q678 108 718 148 Q550 121 413 222Z', wash(89, 178, copper, red));
    path('M477 140 Q528 111 568 115 Q592 110 615 104 L598 119 Q644 109 682 132 Q615 114 572 128 Q540 119 477 140Z', gold);
    mirror(() => {
      oval(404, 307, 58, 68, copper, ink, 6);
      oval(404, 306, 40, 49, peach, fur, 4);
      path('M375 306 C378 277 420 279 419 322 Q397 308 396 333', null, wine, 6);
    });
    path('M576 481 Q504 481 445 413 L455 412 Q400 386 412 324 L398 331 Q418 271 408 221 Q451 131 576 141 Q717 132 742 226 Q728 276 754 331 L740 324 Q750 384 697 412 L707 413 Q648 481 576 481Z', wash(194, 481, copper, gold, red), ink, 6);
    mirror(() => {
      path('M415 227 Q423 279 404 325 L421 313 Q411 382 461 402 Q433 373 441 338 L428 352 Q413 326 437 294 L425 303 Q421 256 438 218Z', mix(wine, 75, copper));
      path('M433 318 Q441 354 459 366 L448 367 L463 390 Q428 368 433 318Z', gold);
    });
    path('M576 464 C510 464 449 408 470 366 C391 303 442 139 576 244 C716 139 760 303 682 366 C703 408 643 464 576 464Z', wash(319, 455, cream, mix(gold, 12, paper), cream), fur, 5);
    mirror(() => {
      path('M457 240 Q508 193 576 261 L576 344 Q514 323 474 359 Q442 325 457 240Z', wash(220, 324, peach, mix(red, 60, cream), peach));
      path('M486 226 Q519 222 553 263 L525 246 544 266Z', mix(red, 60, peach));
      path('M467 274 Q517 268 557 311 Q484 345 467 274Z', snow, ink, 4);
      oval(517, 300, 21, 22, wash(285, 321, red, gold), ink, 4);
      oval(522, 300, 11, 15, ink);
      oval(514, 292, 5, 5, snow);
      path('M445 229 Q501 235 562 288 Q508 272 486 258 L497 270 Q458 257 445 229Z', ink);
      path('M457 266 Q520 269 553 306 Q505 281 470 281Z', fur);
      path('M487 343Q498 353 509 340 M503 348 Q512 353 520 343', null, peach, 4);
    });
    path('M552 354 Q576 337 600 354 L576 365Z', fur);
    path('M569 351 Q574 349 579 350', null, peach, 3);
    path('M520 391 Q586 415 639 379 Q598 435 520 391Z', ink);
    path('M555 428 Q575 435 592 427', null, peach, 4);

    // The golden circlet has a pair of cloud-shaped curls.
    path('M389 199 Q555 125 762 197 L762 223 Q596 154 389 225Z', wash(154, 225, cream, gold, copper), fur, 4);
    path('M397 207 Q573 139 755 204', null, cream, 5);
    mirror(() => {
      const curl = 'M576 209 C579 146 533 130 519 161 C506 195 552 204 546 173';
      path(curl, null, fur, 24);
      path(curl, null, gold, 17);
      path(curl, null, cream, 4);
    });
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(png, 'base64');
}
