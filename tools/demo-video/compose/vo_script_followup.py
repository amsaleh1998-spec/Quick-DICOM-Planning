"""The voiceover of the timeline video (the narrator of vo_script_tour.py; see vo_script.py for the fields). No music under it."""
VOICE = 3  # Kokoro "af_heart"
SPEED = 0.92
# the welcome screen while the video is introduced
HOLDS = {'topen': 5.6}
LINES = [
    ('topen+0.5', 'This is the timeline, in quickdicom.app.', 'This is the timeline, in quick dicom, dot app.'),
    ('topen+3.6', 'It compares scans of the same patient, taken months apart.', None),
    ('topen+6.6', 'Start with the first CBCT.', None),
    ('topen.details', 'This one was taken in July 2026.', 'This one was taken in July, twenty twenty six.'),
    ('tcurve+0.4', 'Draw the panoramic curve along the arch,', None),
    ('tcurve.level+0.8', 'Point by point, from right to left.', None),
    ('tcurve.settled+0.4', 'and go to the area you want to follow.', None),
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
    ('tcompare.close+3.6', 'In this case, there is a furcation involvement,', 'In this case, there is a furkation involvement,'),
    ('tcompare.sinus', 'and sinus membrane thickening.', None),
    ('texport+0.3', 'You can also export both scans as DICOM files,', 'You can also export both scans as dicom files,'),
    ('texport.dialog+2.0', 'already aligned, so they match in any other software.', None),
    ('zip+0.3', 'One ZIP file, with a folder for each date.', 'One zip file, with a folder for each date.'),
    ('outro+0.5', 'The timeline. One patient, over time.', None),
    ('outro', 'quickdicom.app runs in your browser, or can be fully downloaded for Windows.', 'Quick dicom, dot app, runs in your browser, or can be fully downloaded for Windows.'),
]
