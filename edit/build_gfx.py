from design import *

make_bg_plates()

WIN_LIVE = 457          # 936x457  from a 512x250 centre crop
WIN_A    = 553          # 936x553  from 576x340
WIN_B    = 536          # 936x536  from 576x330
WIN_C    = 533          # 936x533  from 576x328

for h, n in ((WIN_LIVE, "chrome_live.png"), (WIN_A, "chrome_A.png"),
             (WIN_B, "chrome_B.png"), (WIN_C, "chrome_C.png")):
    print(n, "window bottom", make_chrome(h, n))

for h, n in ((WIN_LIVE, "mask_live.png"), (WIN_A, "mask_A.png"),
             (WIN_B, "mask_B.png"), (WIN_C, "mask_C.png")):
    rrect_mask((WIN_W, h), WIN_R).convert("RGB").save(os.path.join(GFX, n))

make_text("t1.png", WIN_LIVE,
          kicker="MYSKILLS FOUNDATION",
          headline="A Note of Thanks",
          head_size=78)

make_text("t2.png", WIN_LIVE,
          kicker="WITH SINCERE GRATITUDE TO",
          headline="Rex Trading Sdn. Bhd.",
          body="For your generous donation to MySkills Foundation.")

make_text("t3.png", WIN_LIVE,
          kicker="THE DELIVERY",
          headline="Straight to our campus",
          body="Cartons of food and provisions, brought in by your team.")

make_text("t4.png", WIN_LIVE,
          kicker="OUR STUDENTS",
          headline="Carried in by hand",
          body="Every box was unloaded by the young people it was meant for.")

make_text("t5.png", WIN_A,
          kicker="SIDE BY SIDE",
          headline="Staff and students, together",
          body="Support like this reaches our students directly.",
          head_size=58)

make_text("t6.png", WIN_B,
          kicker="RECEIVED WITH THANKS",
          headline="From everyone at MySkills",
          body="Our students and staff, with the goods you sent.",
          head_size=58)

make_text("t7.png", WIN_C,
          kicker="OUR CAMPUS",
          headline="MySkills Transformation & Entrepreneurship Campus",
          body="Tan Sri Dr B.C. Sekhar Centre for Skills & Innovation.",
          head_size=50)

card_statement_split()
card_end_split()
print("done")
