# A description on markers and shapes, shown when the mouse rests on them.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('netbox_map', '0001_squashed_0007_movable_labels'),
    ]

    operations = [
        migrations.AddField(
            model_name='mapmarker',
            name='description',
            field=models.CharField(blank=True, max_length=200),
        ),
        migrations.AddField(
            model_name='mapshape',
            name='description',
            field=models.CharField(blank=True, max_length=200),
        ),
    ]
