// The plan for the timeline example (two CBCTs of one patient, five months apart): what was worked
// out for this case. Coordinates: mm in the axial Plan view of the first CBCT (its toAB / fromAB).
const plan = {
  /** the folders of the two CBCTs inside the --data folder (the first is opened, the second added to the timeline) */
  first: 'CBCT 2026-07',
  second: 'CBCT 2026-12',
  /** wheel notches (0.4 mm each) from the level the Plan views open on up to the necks of the upper teeth */
  levelNotches: -29,
  /** the maxillary arch at that level, patient right -> left, clicked point by point */
  arch: [[-25.5, 7], [-24.6, -1.3], [-23.2, -5.0], [-17.4, -20.9], [-11.4, -30.8], [-0.5, -38.8], [9.4, -36.6], [17.4, -26.9], [20.3, -17.0], [22.3, -3.0], [23.5, 8]],
  /**
   * Where the section line of the panoramic goes (mm along the curve): the upper right first molar
   * (16). Its sections at 20, 21 and 22 mm cut the buccal and the palatal root with the furcation
   * between them, and above them the floor of the sinus (its membrane, thicker in the second CBCT).
   */
  stops: [21],
};

module.exports = { plan };
