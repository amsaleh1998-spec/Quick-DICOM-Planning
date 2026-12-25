"""The voiceover of the timeline video (the narrator of vo_script_tour.py; see vo_script.py for the fields). No music under it."""
VOICE = 3  # Kokoro "af_heart"
SPEED = 0.92
# the welcome screen while the video is introduced
# the title card; the welcome screen and the Plan views while they are introduced
HOLDS = {'intro': 0.8, 'topen': 3.4, 'tcurve': 1.4}
LINES = [
    ('intro+1.0', 'This is the timeline, in quickdicom.app.', 'This is the timeline, in quick dicom, dot app.'),
    ('topen+0.4', 'It compares scans of the same patient, taken months apart.', None),
    ('topen+4.4', 'Start with the first CBCT.', None),
    ('topen.details', 'This one was taken in July 2026.', 'This one was taken in July, twenty twenty six.'),
    ('tcurve+0.3', 'A panoramic curve is optional. The timeline also works in the MPR views.', 'A panoramic curve is optional. The timeline also works in the M P R views.'),
    ('tcurve.level+0.8', 'Here, we draw one along the arch,', None),
    ('tcurve.settled+0.4', 'and go to the tooth we want to follow.', None),
    ('tadd+0.3', 'Now open the timeline, and add a second scan of the same patient.', None),
    ('picker+0.3', 'This one is from December 2026, five months later.', 'This one is from December, twenty twenty six. Five months later.'),
    ('jaws+0.9', 'Choose the jaw that should match. Here, the maxilla.', None),
    ('talign+0.5', 'The app lines up the two scans by itself.', None),
    ('talign.aligned+0.4', 'Orange is the first scan, blue is the new one.', None),
    ('talign.aligned+4.2', 'Scroll through the slices to check the fit, then add it to the timeline.', None),
    ('talign.added+0.5', 'Both scans are now on the timeline.', None),
    ('tcompare+0.3', 'Now switch between July and December. Same slice, same place.', None),
    ('tcompare.close+0.3', 'This is useful to show any bone loss.', None),
    # (the engine's own "furcation" swallows the first syllable: respelled, see vo_lexicon.txt)
    ('tcompare.furc+0.3', 'In this case, there is a furcation involvement on the first molar,', 'In this case, there is a furkation involvement on the first molar,'),
    ('tcompare.sinus+0.3', 'and sinus membrane thickening.', None),
    ('texport+0.3', 'You can also export both scans as DICOM files,', 'You can also export both scans as dicom files,'),
    ('texport.dialog+2.0', 'already aligned, so they match in any other software.', None),
    ('zip+0.3', 'One ZIP file, with a folder for each date.', 'One zip file, with a folder for each date.'),
    ('outro+0.5', 'The timeline. One patient, over time.', None),
    ('outro', 'quickdicom.app runs in your browser, or can be fully downloaded for Windows.', 'Quick dicom, dot app, runs in your browser, or can be fully downloaded for Windows.'),
]
